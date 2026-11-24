import { expect, test } from "bun:test";
import { createDecoder, encode, OP } from "../src/ipc.ts";
import { toActivity } from "../src/main.ts";

test("a frame is opcode, length (little-endian int32) and JSON", () => {
  const frame = encode(OP.HANDSHAKE, { v: 1, client_id: "123" });
  expect(frame.readInt32LE(0)).toBe(0);
  expect(frame.readInt32LE(4)).toBe(frame.length - 8);
  expect(JSON.parse(frame.subarray(8).toString())).toEqual({ v: 1, client_id: "123" });
});

test("the decoder handles frames split across chunks and several in one chunk", () => {
  const seen: Array<[number, unknown]> = [];
  const feed = createDecoder((op, data) => void seen.push([op, data]));
  const a = encode(OP.FRAME, { evt: "READY" });
  const b = encode(OP.PING, { n: 1 });
  feed(a.subarray(0, 5));
  expect(seen).toHaveLength(0);
  feed(Buffer.concat([a.subarray(5), b]));
  expect(seen).toEqual([
    [OP.FRAME, { evt: "READY" }],
    [OP.PING, { n: 1 }],
  ]);
});

test("a profile becomes a Playing activity; empty fields are left out", () => {
  expect(toActivity({ details: "Competitive", state: "In match", start: "now", party: [1, 5] }, 1000)).toEqual({
    type: 0,
    instance: false,
    details: "Competitive",
    state: "In match",
    timestamps: { start: 1000 },
    party: { id: "custom-presence", size: [1, 5] },
  });
  expect(toActivity({})).toEqual({ type: 0, instance: false });
  expect(toActivity({ largeImage: "https://img.example/a.png", buttons: [{ label: "a", url: "https://a" }, { label: "b", url: "https://b" }, { label: "c", url: "https://c" }] })).toMatchObject({
    assets: { large_image: "https://img.example/a.png" },
    buttons: [{ label: "a" }, { label: "b" }],
  });
});
