import { test, expect } from "@playwright/test";
import { ArchiveUpload, PART_BYTES, type UploadResult } from "../src/lib/backup/upload";
import { uploadArchive, type SendPart } from "../src/lib/backup/upload-client";
import { isNewerSchema } from "../src/lib/backup/restore-db";

/** A backup archive sent in parts (#905): lib/backup/upload.ts and upload-client.ts, without a server. */

const readAll = async (body: ReadableStream<Uint8Array>): Promise<UploadResult> => ({
  status: 200,
  body: Buffer.from(await new Response(body).arrayBuffer()).toString(),
});
const bytes = (s: string) => new TextEncoder().encode(s);

test("the parts arrive as one body, in order, each once", async () => {
  const up = new ArchiveUpload(9, readAll);
  expect(await up.part(0, bytes("abc"))).toEqual({ received: 3 });
  expect(await up.part(0, bytes("abc"))).toEqual({ received: 3 });
  expect(await up.part(6, bytes("ghi"))).toEqual({ outOfOrder: 3 });
  expect(await up.part(3, bytes("def"))).toEqual({ received: 6 });
  // The last one twice at once: a retry while the first is still working.
  const both = await Promise.all([up.part(6, bytes("ghi")), up.part(6, bytes("ghi"))]);
  expect(both).toEqual([{ result: { status: 200, body: "abcdefghi" } }, { result: { status: 200, body: "abcdefghi" } }]);
});

test("a refusal answers the part that caused it", async () => {
  const refused: UploadResult = { status: 403, body: "no" };
  expect(await new ArchiveUpload(9, async () => refused).part(0, bytes("abc"))).toEqual({ result: refused });
  // Read one part, then gave up on the rest.
  const up = new ArchiveUpload(9, async (body) => {
    const reader = body.getReader();
    await reader.read();
    await reader.cancel();
    return { status: 400, body: "not a backup" };
  });
  await up.part(0, bytes("abc"));
  expect(await up.part(3, bytes("def"))).toEqual({ result: { status: 400, body: "not a backup" } });
});

test("an upload nobody continues ends, and lets go of the restore", async () => {
  let error = "";
  const up = new ArchiveUpload(
    9,
    async (body) => {
      try {
        return await readAll(body);
      } catch (err) {
        error = (err as Error).message;
        return { status: 500, body: "stopped" };
      }
    },
    50,
  );
  await up.part(0, bytes("abc"));
  expect(await up.result).toEqual({ status: 500, body: "stopped" });
  expect(error).toContain("stopped");
});

test("the page sends the file in parts and repeats one that failed on the way", async () => {
  const file = new Blob([new Uint8Array(2 * PART_BYTES + 5)]);
  const sent: number[] = [];
  const progress: Array<number | null> = [];
  const failures = [new Error("dropped"), 502, 504];
  const send: SendPart = async (url, part, onSent) => {
    const offset = Number(new URL(url, "http://x").searchParams.get("offset"));
    const failure = offset === PART_BYTES ? failures.shift() : undefined;
    if (failure instanceof Error) throw failure;
    if (failure) return { status: failure, answer: "<html>", finished: false };
    sent.push(offset);
    onSent(part.size);
    const done = offset + part.size === file.size;
    return { status: 200, answer: done ? "restored" : "{}", finished: done };
  };
  expect(await uploadArchive(file, (p) => progress.push(p), send, [0, 0, 0])).toEqual({ status: 200, answer: "restored" });
  expect(sent).toEqual([0, PART_BYTES, 2 * PART_BYTES]);
  expect(progress.at(-1)).toBeNull();
  expect(progress.filter((p) => p !== null).every((p, i, all) => i === 0 || p! >= all[i - 1]!)).toBe(true);
});

test("the restore's own refusal ends the upload at once, and a dead connection does after its tries", async () => {
  const file = new Blob([new Uint8Array(3 * PART_BYTES)]);
  let calls = 0;
  const refuse: SendPart = async () => (calls++, { status: 429, answer: "slow down", finished: true });
  expect(await uploadArchive(file, () => {}, refuse, [0, 0])).toEqual({ status: 429, answer: "slow down" });
  expect(calls).toBe(1);
  calls = 0;
  const dead: SendPart = async () => {
    calls++;
    throw new Error("gone");
  };
  await expect(uploadArchive(file, () => {}, dead, [0, 0])).rejects.toThrow("gone");
  expect(calls).toBe(3);
});

test("only a backup that says it is newer counts as newer", () => {
  expect(isNewerSchema("140_x.sql", "139_y.sql")).toBe(true);
  expect(isNewerSchema("139_x.sql", "139_y.sql")).toBe(false);
  expect(isNewerSchema("99_x.sql", "139_y.sql")).toBe(false);
  for (const odd of [undefined, null, "", "next", 200]) expect(isNewerSchema(odd, "139_y.sql")).toBe(false);
  expect(isNewerSchema("140_x.sql", null)).toBe(false);
});
