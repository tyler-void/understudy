// Signing in to Discord once, as on a console: a code entered at discord.com/activate. Then the token is
// renewed before it ends. The tokens can only show presence (scope sdk.social_layer_presence).

import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const API = "https://discord.com/api/v10/oauth2";
const SCOPES = "openid sdk.social_layer_presence";
/** Renewed this long before it ends. */
const EARLY_MS = 24 * 3_600_000;

export interface Tokens {
  access: string;
  refresh: string;
  /** When the access token ends, in ms. */
  until: number;
}
type Fetch = (url: string, init: RequestInit) => Promise<Response>;
interface Answer {
  status: number;
  body: Record<string, unknown>;
}

async function post(f: Fetch, path: string, form: Record<string, string>): Promise<Answer> {
  const res = await f(API + path, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString(), signal: AbortSignal.timeout(20_000) });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}
const why = (a: Answer) => `${a.status} ${a.body.error ?? a.body.message ?? ""} ${a.body.error_description ?? ""}`.trim();
function tokensFrom(b: Record<string, unknown>, now: number): Tokens {
  if (typeof b.access_token !== "string" || typeof b.refresh_token !== "string") throw new Error("Discord's answer had no tokens");
  return { access: b.access_token, refresh: b.refresh_token, until: now + Number(b.expires_in ?? 0) * 1000 };
}

/** Refused for good: the sign-in was taken back or has ended, so a new one is needed. */
export class SignInNeeded extends Error {}

export async function signIn(clientId: string, show: (code: string, url: string) => void, f: Fetch = fetch, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): Promise<Tokens> {
  const start = await post(f, "/device/authorize", { client_id: clientId, scope: SCOPES });
  if (start.status !== 200) throw new Error(`Discord refused the sign-in: ${why(start)}`);
  const { device_code, user_code, verification_uri, verification_uri_complete, expires_in, interval } = start.body;
  show(String(user_code), String(verification_uri_complete ?? verification_uri));
  let wait = Number(interval ?? 5) * 1000;
  const end = Date.now() + Number(expires_in ?? 300) * 1000;
  while (Date.now() < end) {
    await sleep(wait);
    const a = await post(f, "/token", { grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: String(device_code), client_id: clientId }).catch(() => null);
    if (!a || a.status >= 500) continue; // the code still stands: keep asking
    if (a.status === 200) return tokensFrom(a.body, Date.now());
    if (a.body.error === "slow_down") wait += 5000;
    else if (a.body.error !== "authorization_pending") throw new Error(`the sign-in didn't finish: ${why(a)}`);
  }
  throw new Error("nobody entered the code in time");
}

export async function renew(clientId: string, t: Tokens, f: Fetch = fetch): Promise<Tokens> {
  const a = await post(f, "/token", { grant_type: "refresh_token", refresh_token: t.refresh, client_id: clientId });
  if (a.status === 200) return tokensFrom(a.body, Date.now());
  if (a.body.error === "invalid_grant") throw new SignInNeeded(why(a));
  throw new Error(`couldn't renew the token: ${why(a)}`);
}
export const isOld = (t: Tokens, now = Date.now()) => t.until - now < EARLY_MS;

export async function load(file: string): Promise<Tokens | null> {
  const text = await readFile(file, "utf8").catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return null;
    throw err;
  });
  return text ? (JSON.parse(text) as Tokens) : null;
}
/** Written beside and moved over, readable only by its owner: a lost refresh token means signing in again. */
export async function save(file: string, t: Tokens): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(`${file}.new`, JSON.stringify(t), { mode: 0o600 });
  await chmod(`${file}.new`, 0o600);
  await rename(`${file}.new`, file);
}
