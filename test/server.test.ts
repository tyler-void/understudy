import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isOld, load, renew, save, signIn, SignInNeeded } from "../src/auth.ts";
import { linesFor, parseStatus } from "../src/server.ts";

let dir: string;
beforeEach(async () => void (dir = await mkdtemp(join(tmpdir(), "understudy-"))));
afterEach(() => rm(dir, { recursive: true, force: true }));

function discord(answers: [number, object][]) {
  const asked: [string, Record<string, string>][] = [];
  const f = async (url: string, init: RequestInit) => {
    asked.push([url.replace(/^.*oauth2/, ""), Object.fromEntries(new URLSearchParams(init.body as string))]);
    const [status, body] = answers.shift()!;
    return Response.json(body, { status });
  };
  return { f, asked };
}
const given = { access_token: "A", refresh_token: "R", expires_in: 604800 };

test("signing in: shows the code, waits for it, asks slower when told to, and only for presence", async () => {
  const d = discord([[200, { device_code: "D", user_code: "ABCD", verification_uri: "https://discord.com/activate", expires_in: 300, interval: 5 }], [400, { error: "authorization_pending" }], [400, { error: "slow_down" }], [200, given]]);
  const shown: string[] = [];
  const waits: number[] = [];
  const t = await signIn("1", (c, u) => shown.push(c, u), d.f, async (ms) => void waits.push(ms));
  expect(shown).toEqual(["ABCD", "https://discord.com/activate"]);
  expect(waits).toEqual([5000, 5000, 10000]);
  expect(d.asked[0]).toEqual(["/device/authorize", { client_id: "1", scope: "openid sdk.social_layer_presence" }]);
  expect(t).toMatchObject({ access: "A", refresh: "R" });
  expect([isOld(t), isOld(t, t.until - 3_600_000)]).toEqual([false, true]);
  await expect(signIn("1", () => {}, discord([[400, { error: "invalid_scope" }]]).f)).rejects.toThrow("invalid_scope");
});

test("renewing: a refused sign-in asks for a new one, an outage doesn't", async () => {
  const old = { access: "a", refresh: "r", until: 0 };
  expect((await renew("1", old, discord([[200, given]]).f)).refresh).toBe("R");
  await expect(renew("1", old, discord([[400, { error: "invalid_grant" }]]).f)).rejects.toBeInstanceOf(SignInNeeded);
  const down = renew("1", old, discord([[503, {}]]).f);
  await expect(down).rejects.toThrow("503");
  await expect(down).rejects.not.toBeInstanceOf(SignInNeeded);
});

test("the sign-in is kept for its owner only", async () => {
  const file = join(dir, "deep", "tokens.json");
  expect(await load(file)).toBeNull();
  await save(file, { access: "a", refresh: "r", until: 1 });
  expect(await load(file)).toEqual({ access: "a", refresh: "r", until: 1 });
  expect((await stat(file)).mode & 0o777).toBe(0o600);
});

test("the status file: checked, never faster than Discord allows, and texts stay on their line", () => {
  expect(parseStatus('{"every": 1, "show": []}')).toEqual({ every: 15, show: [] });
  for (const bad of ["{}", '{"show":[{"detail":"x"}]}', '{"show":[{"state":3}]}', '{"show":[{"type":"sleeping"}]}', '{"show":[{"start":"soon"}]}']) expect(() => parseStatus(bad)).toThrow();
  expect(linesFor(undefined, 5)).toEqual(["clear"]);
  expect(linesFor({ details: "a\nclear\tb", start: "now" }, 5)).toEqual(["set\tdetails\ta clear b", "set\tstart\t5", "apply"]);
  expect(linesFor({ state: "ế".repeat(200) }, 5)[0]).toHaveLength(10 + 128);
});
