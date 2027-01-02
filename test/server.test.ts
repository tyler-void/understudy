import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isOld, load, renew, save, signIn, SignInNeeded } from "../src/auth.ts";
import { createKeeper } from "../src/keeper.ts";
import { cardAt, dayAt, linesFile, linesFor, parseStatus } from "../src/server.ts";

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
  const d = discord([[200, { device_code: "D", user_code: "ABCD", verification_uri: "https://discord.com/activate", expires_in: 300, interval: 5 }], [400, { error: "authorization_pending" }], [503, {}], [400, { error: "slow_down" }], [200, given]]);
  const shown: string[] = [];
  const waits: number[] = [];
  const t = await signIn("1", (c, u) => shown.push(c, u), d.f, async (ms) => void waits.push(ms));
  expect(shown).toEqual(["ABCD", "https://discord.com/activate"]);
  expect(waits).toEqual([5000, 5000, 5000, 10000]);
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
  expect(parseStatus('{"every": 1, "show": []}')).toEqual({ every: 15, random: false, show: [] });
  for (const bad of ["{}", '{"show":[{"detail":"x"}]}', '{"show":[{"state":3}]}', '{"show":[{"type":"sleeping"}]}', '{"show":[{"start":"soon"}]}', '{"show":[{"state":"F"}]}', '{"show":[{"name":"Other"}]}']) expect(() => parseStatus(bad)).toThrow();
  expect(linesFor(undefined, 5)).toEqual(["clear"]);
  expect(linesFor({ details: "a\nclear\tb", start: "now" }, 5)).toEqual(["set\tdetails\ta clear b", "set\tstart\t5", "apply"]);
  expect(linesFor({ state: "ế".repeat(200) }, 5)[0]).toHaveLength(10 + 128);
});

test("the day of the year, and a clock that starts anew each midnight, where the person lives", () => {
  const at = (s: string) => Date.parse(s);
  const vn = "Asia/Ho_Chi_Minh";
  expect(dayAt(at("2027-01-02T22:18:50+07:00"), vn)).toEqual({ day: 2, year: 2027, midnight: at("2027-01-02T00:00:00+07:00") });
  expect(dayAt(at("2026-12-31T17:00:00Z"), vn)).toEqual({ day: 1, year: 2027, midnight: at("2027-01-01T00:00:00+07:00") });
  expect(dayAt(at("2026-12-31T16:59:59Z"), vn).day).toBe(365);
  expect(dayAt(at("2028-12-31T12:00:00+07:00"), vn).day).toBe(366);
  expect(dayAt(at("2027-03-28T12:00:00+02:00"), "Europe/Paris").midnight).toBe(at("2027-03-28T00:00:00+01:00")); // the clocks went forward
  expect(dayAt(at("2027-10-31T12:00:00+01:00"), "Europe/Paris").midnight).toBe(at("2027-10-31T00:00:00+02:00")); // and back
  const s = parseStatus(`{"timeZone":"${vn}","lines":"x.txt","card":{"state":"day {day} of {year}","start":"today"}}`, "the dishes");
  expect(linesFor(cardAt(s, 0), 5, at("2027-01-02T22:18:50+07:00"), s.timeZone)).toEqual(["set\tdetails\tthe dishes", "set\tstate\tday 2 of 2027", `set\tstart\t${at("2027-01-02T00:00:00+07:00")}`, "apply"]);
  const june = at("2027-06-30T12:00:00+07:00");
  expect(linesFor({ state: "day {day}: {day*3} mm, {day*0}, {day*}, {days}" }, 5, june, vn)[0]).toBe("set\tstate\tday 181: 543 mm, 0, {day*}, {days}");
  for (const zone of ['"Mars/Base"', "7"]) expect(() => parseStatus(`{"timeZone":${zone},"show":[]}`)).toThrow("timeZone");
});

test("a lines file is a .txt beside the status file, nothing else: never the kept sign-in", () => {
  expect([linesFile("grass.txt"), linesFile(undefined)]).toEqual(["grass.txt", null]);
  for (const bad of ["../data/tokens.json", "/app/data/tokens.json", "tokens.json", "../x.txt", "a/b.txt", ".txt", 5, null]) expect(() => linesFile(bad)).toThrow();
  expect(() => parseStatus('{"lines":"../data/tokens.json"}', "secret")).toThrow();
});

test("lines from a file, in a mixed order: each once a round, the same after a restart, another order next round", () => {
  const s = parseStatus('{"every":3600,"random":true,"lines":"x.txt"}', "one\n\n two \nthree\nfour\nfive\nsix\n");
  const hours = (from: number) => Array.from({ length: 6 }, (_, i) => cardAt(s, (from + i) * 3_600_000)!.details!);
  expect(parseStatus('{"lines":"x.txt","card":{"largeImage":"https://x/y.png","details":"no"}}', "one").show).toEqual([{ largeImage: "https://x/y.png", details: "one" }]);
  for (const card of ['5', '[]', 'null', '{"colour":"red"}']) expect(() => parseStatus(`{"lines":"x.txt","card":${card}}`, "one")).toThrow();
  expect([...hours(0)].sort()).toEqual(["five", "four", "one", "six", "three", "two"]);
  expect(hours(0)).toEqual(hours(0));
  expect(new Set([0, 6, 12, 18].map((h) => hours(h).join())).size).toBeGreaterThan(1);
  expect(cardAt(s, 3_599_999)).toEqual(cardAt(s, 0));
  expect(cardAt({ ...s, show: [] }, 0)).toBeUndefined();
  expect(cardAt({ ...s, random: false }, 7 * 3_600_000)!.details).toBe("two");
});

const WEEK = 7 * 86_400_000;
function keeping(over: { until?: number; renew?: () => Promise<any>; save?: () => Promise<void> } = {}) {
  const told: string[] = [];
  const waits: number[] = [];
  const saved: string[] = [];
  let due: (() => void) | null = null;
  let renewals = 0;
  const k = createKeeper({
    tokens: { access: "old", refresh: "r", until: over.until ?? Date.now() + WEEK },
    tell: (...l) => void told.push(...l), log: () => {}, onReady: () => void told.push("ready"),
    renew: over.renew ?? (async () => ({ access: `new${++renewals}`, refresh: "r2", until: Date.now() + WEEK })),
    signIn: async () => ({ access: "signed", refresh: "r3", until: Date.now() + WEEK }),
    save: over.save ?? (async () => {}).bind(null),
    later: (ms, f) => { waits.push(ms); due = f; },
  });
  const wake = async () => { due!(); await Bun.sleep(1); };
  return { k, told, waits, saved, wake };
}

test("a connection that ended is made again, waiting longer each time, and at once quick again after it worked", async () => {
  const x = keeping();
  await x.k.start();
  for (let i = 0; i < 9; i++) { await x.k.status("Disconnected", "ConnectionFailed 0"); await x.k.status("Disconnected", ""); await x.wake(); }
  expect(x.told).toEqual(Array(10).fill("token\told"));
  expect(x.waits).toEqual([5000, 10000, 20000, 40000, 80000, 160000, 320000, 600000, 600000]);
  await x.k.status("Ready", "");
  await x.k.status("Disconnected", "");
  expect(x.waits.at(-1)).toBe(5000);
  x.k.stop();
  await x.wake();
  await x.k.status("Disconnected", "");
  expect(x.told.at(-1)).toBe("ready");
  expect(x.waits).toHaveLength(10);
});

test("closed by Discord or ending: a new token first; refused for good: a new sign-in", async () => {
  const x = keeping();
  await x.k.status("Disconnected", "UnexpectedClose 4004");
  await x.wake();
  expect(x.told).toEqual(["token\tnew1"]);
  await Promise.all([x.k.check(true), x.k.check(true)]);
  expect(x.told.slice(1).every((l) => l === "token\tnew2")).toBe(true); // two at once renew once
  const y = keeping({ until: Date.now(), renew: async () => { throw new SignInNeeded("no"); } });
  await y.k.start();
  expect(y.told).toEqual(["token\tsigned"]);
  const z = keeping({ until: Date.now(), renew: async () => { throw new Error("503"); } });
  await z.k.start();
  expect(z.told).toEqual(["token\told"]);
});

test("a new sign-in that can't be written isn't lost: it's used, and written later", async () => {
  let full = true;
  const kept: number[] = [];
  const x = keeping({ until: Date.now(), save: async () => { if (full) throw new Error("disk full"); kept.push(1); } });
  await x.k.start();
  expect(x.told).toEqual(["token\tnew1"]);
  full = false;
  await x.k.check();
  expect(kept).toEqual([1]);
  expect(x.told).toHaveLength(1);
});
