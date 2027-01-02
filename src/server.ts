// understudy on a server: your Rich Presence through Discord's Social SDK, with no Discord app open.
//
//   DISCORD_CLIENT_ID=<application id> bun src/server.ts <status.json>
//
// The first time, it prints a code to enter at discord.com/activate. The file is read again when it
// changes: {"every": 30, "show": [{"details": "...", "state": "..."}]}. An empty "show" shows nothing.
// {"every": 3600, "random": true, "lines": "lines.txt"} shows the lines of a text file beside it;
// what's in "card" (an image, say) goes with every line.
//   DATA_DIR   where the sign-in is kept (default data)

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { load, renew, save, signIn } from "./auth.ts";
import { createKeeper } from "./keeper.ts";

const TYPES = ["playing", "listening", "watching", "competing"] as const;
export interface Card {
  type?: (typeof TYPES)[number];
  details?: string;
  state?: string;
  largeImage?: string;
  largeText?: string;
  smallImage?: string;
  smallText?: string;
  /** "now" (when this started), "today" (the last midnight) or an ISO date: Discord counts from it. */
  start?: string;
}
export interface Status {
  every: number;
  /** In a mixed order, each once before any comes again. */
  random: boolean;
  show: Card[];
  /** Whose midnight, and whose {day} and {year} in the texts; this machine's without it. */
  timeZone?: string;
}
const FIELDS = ["type", "details", "state", "largeImage", "largeText", "smallImage", "smallText", "start"] as const;

/** The file named by "lines", or null. Only a .txt right beside the status file: what's in it is shown to the world. */
export function linesFile(name: unknown): string | null {
  if (name === undefined) return null;
  if (typeof name !== "string" || !/^[\w-][\w .-]*\.txt$/.test(name)) throw new Error('"lines" must be the name of a .txt file beside this one');
  return name;
}

/** `lines` is the text of the file named by "lines", when there is one. */
export function parseStatus(text: string, lines: string | null = null): Status {
  const raw = JSON.parse(text) as { every?: unknown; show?: unknown; random?: unknown; lines?: unknown; card?: unknown; timeZone?: unknown };
  linesFile(raw.lines);
  if (raw.card !== undefined && (typeof raw.card !== "object" || raw.card === null || Array.isArray(raw.card))) throw new Error('"card" must be a card');
  const show = raw.lines === undefined ? raw.show : (lines ?? "").split("\n").map((l) => l.trim()).filter(Boolean).map((details) => ({ ...(raw.card as Card | undefined), details }));
  if (!Array.isArray(show)) throw new Error('"show" must be a list');
  const every = Math.max(15, Number(raw.every ?? 30)); // Discord takes about one update every 15 s
  if (!Number.isFinite(every)) throw new Error('"every" must be a number of seconds');
  show.forEach((c: Record<string, unknown>, i) => {
    for (const [k, v] of Object.entries(c)) {
      if (!FIELDS.includes(k as never) || typeof v !== "string") throw new Error(`show[${i}].${k} isn't a known text field`);
      if (k.endsWith("Image") ? v.length > 256 : !["type", "start"].includes(k) && ([...v].length < 2 || [...v].length > 128)) throw new Error(`show[${i}].${k} must be ${k.endsWith("Image") ? "at most 256" : "2 to 128"} characters`);
    }
    if (c.type && !TYPES.includes(c.type as never)) throw new Error(`show[${i}].type must be ${TYPES.join(", ")}`);
    if (typeof c.start === "string" && c.start !== "now" && c.start !== "today" && Number.isNaN(Date.parse(c.start))) throw new Error(`show[${i}].start isn't a date`);
  });
  if (raw.timeZone !== undefined) {
    try {
      if (typeof raw.timeZone !== "string") throw new Error();
      new Intl.DateTimeFormat("en", { timeZone: raw.timeZone });
    } catch {
      throw new Error('"timeZone" must be one like "Asia/Ho_Chi_Minh"');
    }
  }
  return { every, random: raw.random === true, show: show as Card[], ...(raw.timeZone ? { timeZone: raw.timeZone as string } : {}) };
}

/** Which card is on at this moment. It depends on the clock alone, so a restart goes on with the same one. */
export function cardAt(s: Status, now: number): Card | undefined {
  const n = s.show.length;
  if (n === 0) return undefined;
  const turn = Math.floor(now / 1000 / s.every);
  if (!s.random) return s.show[turn % n];
  // Each round through the list has its own order: a shuffle whose dice start from the round's number.
  let seed = Math.floor(turn / n) + 1;
  const roll = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  const order = s.show.map((_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const k = Math.floor(roll() * (i + 1));
    [order[i], order[k]] = [order[k] as number, order[i] as number];
  }
  return s.show[order[turn % n] as number];
}

/** The day of the year and the year at `now`, and when that day began, on the clocks of `timeZone`. */
export function dayAt(now: number, timeZone?: string): { day: number; year: number; midnight: number } {
  const clock = (ms: number) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(ms).map((x) => [x.type, Number(x.value)]));
    return p as { year: number; month: number; day: number; hour: number; minute: number; second: number };
  };
  const c = clock(now);
  let midnight = Math.floor(now / 1000) * 1000 - ((c.hour * 60 + c.minute) * 60 + c.second) * 1000;
  // On a day the clocks change, that's an hour off.
  const m = clock(midnight);
  if (m.hour !== 0) midnight += (m.day === c.day ? -m.hour : 24 - m.hour) * 3_600_000;
  return { day: Math.round((Date.UTC(c.year, c.month - 1, c.day) - Date.UTC(c.year, 0, 0)) / 86_400_000), year: c.year, midnight };
}

/** The connector's lines (native/presence.cpp) for one card; texts can't break out of their line, and fit Discord's 128. */
export function linesFor(card: Card | undefined, startedAt: number, now = Date.now(), timeZone?: string): string[] {
  if (!card) return ["clear"];
  const today = dayAt(now, timeZone);
  const filled = (s: string) => s.replace(/\{day(?:\*(\d{1,3}))?\}/g, (_, times?: string) => String(today.day * Number(times ?? 1))).replaceAll("{year}", String(today.year));
  return [
    ...FIELDS.flatMap((k) => {
      const v = card[k];
      if (!v) return [];
      const text = k === "start" ? String(v === "now" ? startedAt : v === "today" ? today.midnight : Date.parse(v)) : [...(k.endsWith("Image") ? v : filled(v)).replace(/[\t\r\n]+/g, " ")].slice(0, k.endsWith("Image") ? 256 : 128).join("");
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
  // Set before anything else: a stop during the sign-in should be heard too.
  let child: { kill(signal: "SIGTERM"): void } | null = null;
  let keeper: ReturnType<typeof createKeeper> | null = null;
  for (const s of ["SIGINT", "SIGTERM"] as const)
    process.on(s, () => {
      keeper?.stop();
      if (child) child.kill("SIGTERM");
      else process.exit(0);
    });

  const keep = join(process.env.DATA_DIR ?? "data", "tokens.json");
  const startedAt = Date.now();
  const ask = async () => {
    const t = await signIn(clientId, (code, url) => log(`sign in: open ${url} and enter ${code}`));
    log("signed in");
    return t;
  };
  let tokens = await load(keep);
  if (!tokens) {
    tokens = await ask();
    await save(keep, tokens);
  }

  let status: Status = { every: 30, random: false, show: [] };
  let seen: string | null = null;
  const read = async () => {
    let text = "";
    let lines: string | null = null;
    try {
      text = await readFile(file, "utf8");
      const name = linesFile((JSON.parse(text) as { lines?: unknown }).lines);
      if (name) lines = await readFile(join(dirname(file), name), "utf8");
      if (`${text}\n${lines}` === seen) return;
      status = parseStatus(text, lines);
      seen = `${text}\n${lines}`;
      log(`${file}: ${status.show.length} to show`);
    } catch (err) {
      const problem = (err as Error).message;
      if (seen !== problem) log(`${file}: kept what was there: ${problem}`);
      seen = problem;
    }
  };
  await read();

  const connector = Bun.spawn([join(import.meta.dir, "../dist/presence")], { stdin: "pipe", stdout: "pipe", stderr: "inherit", env: { HOME: process.env.HOME ?? "/tmp" } });
  child = connector;
  const tell = (...lines: string[]) => {
    connector.stdin.write(`${lines.join("\n")}\n`);
    void connector.stdin.flush();
  };
  let ready = false;
  let sent = "";
  const show = () => {
    if (!ready) return;
    const lines = linesFor(cardAt(status, Date.now()), startedAt, Date.now(), status.timeZone);
    if (lines.join("\n") !== sent) tell(...lines);
    sent = lines.join("\n");
  };
  const k = createKeeper({
    tokens, tell, log,
    renew: (t) => renew(clientId, t),
    signIn: ask,
    save: (t) => save(keep, t),
    onReady: () => {
      ready = true;
      sent = "";
      show();
    },
  });
  keeper = k;
  tell(`app\t${clientId}`);
  void k.start(); // not waited for: it may need a new sign-in, and a stop should be heard meanwhile
  setInterval(() => void read().then(show), 15_000);
  setInterval(() => void k.check(), 3_600_000);

  let rest = "";
  for await (const chunk of connector.stdout.pipeThrough(new TextDecoderStream())) {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      const [what, a = "", b = ""] = line.split("\t");
      if (what === "status") {
        if (a !== "Ready") ready = false;
        void k.status(a, b);
      } else if (what === "expiring") void k.check(true);
      else if (what === "failed") log(`discord: ${a}`);
    }
  }
  process.exit((await connector.exited) === 0 ? 0 : 1); // whatever runs this starts it again
}

if (import.meta.main) await main();
