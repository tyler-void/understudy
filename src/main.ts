// custom-presence: show a Rich Presence activity on your Discord profile from a JSON profile.
//
//   bun src/main.ts profiles/valorant.json
//
// Runs on the computer where the Discord desktop app runs; the activity stays while this runs, and
// Ctrl+C (or stopping the service) clears it. If Discord restarts, it reconnects.
// The "Playing ..." name is the name of the Discord application whose ID is in the profile (or in
// DISCORD_CLIENT_ID): Discord doesn't let RPC choose it.

import { readFile } from "node:fs/promises";
import { connect, findSocket } from "./ipc.ts";

interface Profile {
  /** The Discord application's ID (Developer Portal -> General Information). DISCORD_CLIENT_ID overrides it. */
  clientId?: string;
  details?: string;
  state?: string;
  /** "now" (when this starts), an ISO date, or omit for no elapsed time. */
  start?: string;
  largeImage?: string;
  largeText?: string;
  smallImage?: string;
  smallText?: string;
  /** [current, max], e.g. [1, 5]. */
  party?: [number, number];
  /** Up to 2 buttons with a label and an https URL. */
  buttons?: { label: string; url: string }[];
}

const RETRY_MS = 15_000;

export function toActivity(p: Profile, startedAt = Date.now()): Record<string, unknown> {
  const activity: Record<string, unknown> = { type: 0, instance: false };
  if (p.details) activity.details = p.details.slice(0, 128);
  if (p.state) activity.state = p.state.slice(0, 128);
  if (p.start) activity.timestamps = { start: p.start === "now" ? startedAt : Date.parse(p.start) };
  const assets: Record<string, string> = {};
  if (p.largeImage) assets.large_image = p.largeImage;
  if (p.largeText) assets.large_text = p.largeText;
  if (p.smallImage) assets.small_image = p.smallImage;
  if (p.smallText) assets.small_text = p.smallText;
  if (Object.keys(assets).length > 0) activity.assets = assets;
  if (p.party) activity.party = { id: "custom-presence", size: p.party };
  if (p.buttons?.length) activity.buttons = p.buttons.slice(0, 2);
  return activity;
}

async function main(): Promise<void> {
  const file = process.argv[2];
  if (!file) {
    console.error("usage: bun src/main.ts <profile.json>");
    process.exit(1);
  }
  const profile = JSON.parse(await readFile(file, "utf8")) as Profile;
  const clientId = process.env.DISCORD_CLIENT_ID ?? profile.clientId;
  if (!clientId || !/^\d{17,20}$/.test(clientId)) {
    console.error("Set clientId in the profile, or DISCORD_CLIENT_ID: the application ID from the Discord Developer Portal.");
    process.exit(1);
  }
  const startedAt = Date.now();
  let stopping = false;
  let current: Awaited<ReturnType<typeof connect>> | null = null;
  const stop = () => {
    stopping = true;
    current?.close(); // closing the connection clears the activity
    setTimeout(() => process.exit(0), 200);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  while (!stopping) {
    const socket = findSocket();
    if (!socket) {
      console.log(`Discord isn't running (no discord-ipc socket); retrying in ${RETRY_MS / 1000} s`);
    } else {
      try {
        current = await connect(socket, clientId);
        await current.setActivity(toActivity(profile, startedAt));
        console.log(`Presence set${current.user?.username ? ` for ${current.user.username}` : ""}. Ctrl+C clears it.`);
        console.log(`Discord closed the connection: ${await current.closed}`);
      } catch (err) {
        console.log(`Could not set the presence: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (!stopping) await new Promise((r) => setTimeout(r, RETRY_MS));
  }
}

if (import.meta.main) await main();
