import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { askAvahi } from "./hostFacts.ts";

// Asks a stand-in Avahi, which does as `answer` says once it has the question. An answer that
// never settles fails here rather than hanging the run.
async function ask(answer: (socket: Socket, question: string) => void, withinMs: number) {
  const dir = await mkdtemp(join(tmpdir(), "rbx-avahi-"));
  const path = join(dir, "socket");
  const server = createServer((socket) => {
    socket.on("error", () => undefined);
    socket.once("data", (question) => answer(socket, question.toString()));
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  let giveUp: ReturnType<typeof setTimeout> | undefined;
  const unsettled = new Promise<"unsettled">((resolve) => (giveUp = setTimeout(() => resolve("unsettled"), 1_000)));
  try {
    return await Promise.race([askAvahi("192.168.1.10", path, withinMs), unsettled]);
  } finally {
    clearTimeout(giveUp);
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
}

test("Avahi is asked for the address, and its answer is the name", async () => {
  const name = await ask((socket, question) => socket.end(question === "RESOLVE-ADDRESS 192.168.1.10\n" ? "+ 2 0 example.local\n" : "-1\n"), 5_000);
  assert.equal(name, "example");
});

test("Avahi hanging up without an answer is no name, at once", async () => {
  assert.equal(await ask((socket) => socket.end(), 5_000), null);
});

test("an answer that dribbles in is no name once the deadline passes", async () => {
  const name = await ask((socket) => {
    const drip = setInterval(() => socket.write("+"), 50);
    socket.once("close", () => clearInterval(drip));
  }, 300);
  assert.equal(name, null);
});
