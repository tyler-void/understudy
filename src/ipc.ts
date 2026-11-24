// Discord's local RPC: the desktop app listens on a Unix socket ($XDG_RUNTIME_DIR/discord-ipc-0..9
// on Linux). Frames are an int32 opcode and an int32 length, little-endian, then that many bytes
// of JSON. The activity lasts while the connection is open: closing it clears the activity.

import { createConnection, type Socket } from "node:net";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export const OP = { HANDSHAKE: 0, FRAME: 1, CLOSE: 2, PING: 3, PONG: 4 } as const;

export function encode(op: number, payload: unknown): Buffer {
  const json = Buffer.from(JSON.stringify(payload), "utf8");
  const header = Buffer.alloc(8);
  header.writeInt32LE(op, 0);
  header.writeInt32LE(json.length, 4);
  return Buffer.concat([header, json]);
}

/** Splits a byte stream into frames; keeps a partial frame for the next chunk. */
export function createDecoder(onFrame: (op: number, data: Record<string, unknown>) => void) {
  let buffered = Buffer.alloc(0);
  return (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk]);
    while (buffered.length >= 8) {
      const op = buffered.readInt32LE(0);
      const length = buffered.readInt32LE(4);
      if (buffered.length < 8 + length) return;
      const body = buffered.subarray(8, 8 + length).toString("utf8");
      buffered = buffered.subarray(8 + length);
      try {
        onFrame(op, JSON.parse(body) as Record<string, unknown>);
      } catch {
        // a frame that isn't JSON: ignore it
      }
    }
  };
}

/** The first discord-ipc socket that exists. Flatpak and Snap Discord put it under app/... */
export function findSocket(runtimeDir = process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.() ?? 1000}`): string | null {
  const dirs = [runtimeDir, join(runtimeDir, "app/com.discordapp.Discord"), join(runtimeDir, "snap.discord"), process.env.TMPDIR ?? "/tmp"];
  for (const dir of dirs) {
    for (let i = 0; i < 10; i++) {
      const path = join(dir, `discord-ipc-${i}`);
      if (existsSync(path)) return path;
    }
  }
  return null;
}

export interface Connection {
  /** Sets (or replaces) the activity; null clears it. Resolves once Discord accepted it. */
  setActivity(activity: Record<string, unknown> | null): Promise<void>;
  close(): void;
  /** Resolves when Discord closes the connection (it quit, or rejected the client ID). */
  closed: Promise<string>;
  user: { username?: string } | null;
}

/** Connects and does the handshake with an application's client ID. */
export function connect(socketPath: string, clientId: string): Promise<Connection> {
  return new Promise((resolve, reject) => {
    const socket: Socket = createConnection(socketPath);
    const pending = new Map<string, { ok: () => void; fail: (e: Error) => void }>();
    let ready = false;
    let resolveClosed: (why: string) => void = () => {};
    const closed = new Promise<string>((r) => (resolveClosed = r));

    const connection: Connection = {
      user: null,
      closed,
      setActivity(activity) {
        const nonce = randomUUID();
        return new Promise((ok, fail) => {
          pending.set(nonce, { ok, fail });
          socket.write(encode(OP.FRAME, { cmd: "SET_ACTIVITY", args: { pid: process.pid, activity }, nonce }));
        });
      },
      close() {
        socket.end();
      },
    };

    socket.on(
      "data",
      createDecoder((op, data) => {
        if (op === OP.PING) socket.write(encode(OP.PONG, data));
        if (op === OP.CLOSE) {
          const why = String(data.message ?? data.code ?? "closed by Discord");
          if (!ready) reject(new Error(`Discord refused the handshake: ${why}`));
          resolveClosed(why);
          socket.destroy();
          return;
        }
        if (op !== OP.FRAME) return;
        if (data.evt === "READY" && !ready) {
          ready = true;
          connection.user = ((data.data as Record<string, unknown>)?.user as { username?: string }) ?? null;
          resolve(connection);
          return;
        }
        const waiting = typeof data.nonce === "string" ? pending.get(data.nonce) : undefined;
        if (!waiting) return;
        pending.delete(data.nonce as string);
        if (data.evt === "ERROR") waiting.fail(new Error(String((data.data as Record<string, unknown>)?.message ?? "Discord rejected the activity")));
        else waiting.ok();
      }),
    );
    socket.on("error", (err) => {
      if (!ready) reject(err);
      resolveClosed(err.message);
    });
    socket.on("close", () => resolveClosed("connection closed"));
    socket.on("connect", () => socket.write(encode(OP.HANDSHAKE, { v: 1, client_id: clientId })));
  });
}
