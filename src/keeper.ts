// Keeps the presence up through the connector: connects again when the connection ends, and renews the
// sign-in when it's old or refused. Everything it needs is handed in, so it can be tested without Discord.

import { isOld, SignInNeeded, type Tokens } from "./auth.ts";

export interface KeeperDeps {
  tokens: Tokens;
  /** Lines for the connector. */
  tell(...lines: string[]): void;
  renew(t: Tokens): Promise<Tokens>;
  /** A new sign-in, with a code someone has to enter. */
  signIn(): Promise<Tokens>;
  save(t: Tokens): Promise<void>;
  /** Connected: show what's on. */
  onReady(): void;
  log(s: string): void;
  later?(ms: number, f: () => void): void;
}

const FIRST_WAIT = 5000;
const LONGEST_WAIT = 10 * 60_000;

export function createKeeper(deps: KeeperDeps) {
  const later = deps.later ?? ((ms, f) => void setTimeout(f, ms));
  let tokens = deps.tokens;
  let unsaved = false;
  let wait = FIRST_WAIT;
  let waiting = false;
  let stopped = false;
  let working: Promise<void> | null = null;

  /** Discord may accept each refresh token only once, so a new one is kept in memory even when it can't be written yet. */
  async function save() {
    try {
      await deps.save(tokens);
      unsaved = false;
    } catch (err) {
      unsaved = true;
      deps.log(`couldn't save the sign-in, will try again: ${(err as Error).message}`);
    }
  }
  /** One at a time: a second caller waits for the first one's result. */
  function renew(): Promise<void> {
    working ??= (async () => {
      try {
        tokens = await deps.renew(tokens);
        deps.log("token renewed");
      } catch (err) {
        if (!(err instanceof SignInNeeded)) return deps.log(`${(err as Error).message}; trying again later`);
        tokens = await deps.signIn();
      }
      await save();
    })()
      .catch((err: Error) => deps.log(err.message))
      .finally(() => (working = null));
    return working;
  }
  const connect = () => !stopped && deps.tell(`token\t${tokens.access}`);

  return {
    async start() {
      if (isOld(tokens)) await renew();
      connect();
    },
    /** A status line of the connector's. */
    async status(name: string, error: string) {
      deps.log(`discord: ${name}${error ? ` (${error})` : ""}`);
      if (name === "Ready") {
        wait = FIRST_WAIT;
        deps.onReady();
      }
      if (name !== "Disconnected" || stopped || waiting) return;
      // The SDK mends short drops itself; this one is final, and nobody else will try again.
      waiting = true;
      const ms = wait;
      wait = Math.min(wait * 2, LONGEST_WAIT);
      deps.log(`connecting again in ${ms / 1000} s`);
      later(ms, async () => {
        // Closed by Discord: often a token it no longer takes, whatever its date says.
        if (error.startsWith("UnexpectedClose") || isOld(tokens)) await renew();
        waiting = false;
        connect();
      });
    },
    /** Every hour, and when the SDK says the token is ending. */
    async check(ending = false) {
      if (unsaved) await save();
      if (!ending && !isOld(tokens)) return;
      const before = tokens.access;
      await renew();
      if (tokens.access !== before && !waiting) connect();
    },
    stop() {
      stopped = true;
    },
  };
}
