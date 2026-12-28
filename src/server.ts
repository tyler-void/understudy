// understudy on a server: your Rich Presence through Discord's Social SDK, with no Discord app open.
//
//   DISCORD_CLIENT_ID=<application id> bun src/server.ts <status.json>
//
// The first time, it prints a code to enter at discord.com/activate. The file is read again when it
// changes: {"every": 30, "show": [{"details": "...", "state": "..."}]}. An empty "show" shows nothing.
//   DATA_DIR   where the sign-in is kept (default data)

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isOld, load, renew, save, signIn, SignInNeeded, type Tokens } from "./auth.ts";

const TYPES = ["playing", "listening", "watching", "competing"] as const;
export interface Card {
  type?: (typeof TYPES)[number];
  name?: string;
  details?: string;
  state?: string;
  largeImage?: string;
  largeText?: string;
  smallImage?: string;
  smallText?: string;
  /** "now" (when this started) or an ISO date: Discord counts from it. */
  start?: string;
}
export interface Status {
  every: number;
  show: Card[];
}
const FIELDS = ["type", "name", "details", "state", "largeImage", "largeText", "smallImage", "smallText", "start"] as const;

export function parseStatus(text: string): Status {
  const raw = JSON.parse(text) as { every?: unknown; show?: unknown };
  if (!Array.isArray(raw.show)) throw new Error('"show" must be a list');
  const every = Math.max(15, Number(raw.every ?? 30)); // Discord takes about one update every 15 s
  if (!Number.isFinite(every)) throw new Error('"every" must be a number of seconds');
  raw.show.forEach((c: Record<string, unknown>, i) => {
    for (const [k, v] of Object.entries(c)) if (!FIELDS.includes(k as never) || typeof v !== "string") throw new Error(`show[${i}].${k} isn't a known text field`);
    if (c.type && !TYPES.includes(c.type as never)) throw new Error(`show[${i}].type must be ${TYPES.join(", ")}`);
    if (typeof c.start === "string" && c.start !== "now" && Number.isNaN(Date.parse(c.start))) throw new Error(`show[${i}].start isn't a date`);
  });
  return { every, show: raw.show as Card[] };
}

/** The connector's lines (native/presence.cpp) for one card; texts can't break out of their line, and fit Discord's 128. */
export function linesFor(card: Card | undefined, startedAt: number): string[] {
  if (!card) return ["clear"];
  return [
    ...FIELDS.flatMap((k) => {
      const v = card[k];
      if (!v) return [];
      const text = k === "start" ? String(v === "now" ? startedAt : Date.parse(v)) : [...v.replace(/[\t\r\n]+/g, " ")].slice(0, k.endsWith("Image") ? 300 : 128).join("");
      return [`set\t${k}\t${text}`];
    }),
    "apply",
  ];
}

const log = (s: string) => console.log(`${new Date().toISOString()} ${s}`);

async function main(): Promise<void> {
  const file = process.argv[2];
  const clientId = process.env.DISCORD_CLIENT_ID ?? "";
  if (!file || !/^\d{17,20}$/.test(clientId)) {
    console.error("usage: DISCORD_CLIENT_ID=<application id> bun src/server.ts <status.json>");
    process.exit(1);
  }
  const keep = join(process.env.DATA_DIR ?? "data", "tokens.json");
  const startedAt = Date.now();
  const ask = async (): Promise<Tokens> => {
    const t = await signIn(clientId, (code, url) => log(`sign in: open ${url} and enter ${code}`));
    await save(keep, t);
    log("signed in");
    return t;
  };
  const fresh = async (t: Tokens): Promise<Tokens> => {
    try {
      const next = await renew(clientId, t);
      await save(keep, next);
      log("token renewed");
      return next;
    } catch (err) {
      if (err instanceof SignInNeeded) return ask();
      if (t.until > Date.now()) return log(`${(err as Error).message}; trying again later`), t;
      throw err;
    }
  };
  let tokens = (await load(keep)) ?? (await ask());
  if (isOld(tokens)) tokens = await fresh(tokens);

  const child = Bun.spawn([join(import.meta.dir, "../dist/presence")], { stdin: "pipe", stdout: "pipe", stderr: "inherit", env: { HOME: process.env.HOME ?? "/tmp" } });
  const tell = (...lines: string[]) => {
    child.stdin.write(`${lines.join("\n")}\n`);
    void child.stdin.flush();
  };
  let status: Status = { every: 30, show: [] };
  let text = "";
  let n = 0;
  let ready = false;
  let sent = "";
  const show = () => {
    if (!ready) return;
    const lines = linesFor(status.show[n % Math.max(1, status.show.length)], startedAt);
    if (lines.join("\n") !== sent) tell(...lines);
    sent = lines.join("\n");
  };
  const read = async () => {
    const now = await readFile(file, "utf8").catch(() => text);
    if (now === text) return;
    text = now;
    try {
      status = parseStatus(now);
      n = 0;
      log(`${file}: ${status.show.length} to show`);
    } catch (err) {
      log(`${file}: kept what was there: ${(err as Error).message}`);
    }
  };
  await read();
  tell(`app\t${clientId}`, `token\t${tokens.access}`);
  let last = Date.now();
  setInterval(async () => {
    await read();
    if (Date.now() - last >= status.every * 1000) {
      n++;
      last = Date.now();
      show();
    }
  }, 5000);
  let renewing = false;
  const renewNow = async () => {
    if (renewing) return;
    renewing = true;
    const before = tokens.access;
    tokens = await fresh(tokens).catch((err: Error) => (log(err.message), tokens));
    if (tokens.access !== before) tell(`token\t${tokens.access}`);
    renewing = false;
  };
  setInterval(() => void (isOld(tokens) && renewNow()), 3_600_000);
  for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => child.kill("SIGTERM"));

  let rest = "";
  for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      const [what, a = "", b = ""] = line.split("\t");
      if (what === "status") {
        log(`discord: ${a}${b ? ` (${b})` : ""}`);
        ready = a === "Ready";
        sent = "";
        show();
      } else if (what === "expiring") void renewNow();
      else if (what === "failed") log(`discord: ${a}`);
    }
  }
  process.exit((await child.exited) === 0 ? 0 : 1); // whatever runs this starts it again
}

if (import.meta.main) await main();
