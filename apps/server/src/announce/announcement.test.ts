import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as ServerPaths from "../config/ServerPaths.ts";
import * as Announcement from "./Announcement.ts";
import type { AnnounceInterface } from "./interfaces.ts";
import type { HostFacts } from "./plan.ts";
import type { AnnounceRecord } from "./record.ts";

// A stand-in network: what was published where, what's on it now, and how starting goes.
type Unused = ReadonlyArray<{ readonly name: string; readonly reason: string }>;
const standIn = (start: () => Promise<Unused> = async () => []) => {
  const published: Array<{ record: AnnounceRecord; interfaces: ReadonlyArray<AnnounceInterface> }> = [];
  let live = 0;
  let problem: string | null = null;
  const publisher = (record: AnnounceRecord, interfaces: ReadonlyArray<AnnounceInterface>) => {
    published.push({ record, interfaces });
    live++;
    problem = null;
    return { ready: start(), stop: async () => void live--, problem: () => problem };
  };
  return { published, publisher, live: () => live, fail: (why: string) => (problem = why) };
};

const port = (name: string): AnnounceInterface => ({ name, address: "192.168.1.10", netmask: "255.255.255.0" });
const LAN: HostFacts = { inContainer: false, hostName: "example", responderName: "example", responder: "avahi", interfaces: [port("eth0")] };

const run = async <A>(wiring: Announcement.AnnounceWiring, use: (service: Announcement.Announcement["Service"]) => Effect.Effect<A, unknown>, dir?: string) => {
  const stateDir = dir ?? (await mkdtemp(join(tmpdir(), "rbx-announce-")));
  const logs: string[] = [];
  const layer = Announcement.layer(wiring).pipe(
    Layer.provide(ServerPaths.layer(stateDir)),
    Layer.provide(NodeServices.layer),
    // Merged, so what a call re-plans is captured as well as the background passes.
    Layer.provideMerge(Logger.layer([Logger.make(({ message }) => void logs.push(String(message)))])),
  );
  const result = await Effect.runPromise(Effect.flatMap(Announcement.Announcement, use).pipe(Effect.provide(layer)));
  return { result, logs, stateDir };
};

test("serve announces the record on the planned interfaces, and withdraws it when it stops", async () => {
  const net = standIn();
  const { result } = await run({ optionOff: false, host: async () => LAN, publisher: net.publisher }, (service) => service.status);
  assert.deepEqual(result, { enabled: true, state: "announcing" });
  assert.deepEqual(net.published, [{ record: { name: "example", port: 22, txt: { v: "1" } }, interfaces: [port("eth0")] }]);
  assert.equal(net.live(), 0);
});

test("the owner's switch withdraws the announcement and stays off across restarts", async () => {
  const net = standIn();
  const wiring = { optionOff: false, host: async () => LAN, publisher: net.publisher };
  const first = await run(wiring, (service) =>
    Effect.gen(function* () {
      const off = yield* service.setEnabled(false);
      return { off, live: net.live() };
    }),
  );
  assert.deepEqual(first.result, { off: { enabled: false, state: "off" }, live: 0 });
  const again = await run(wiring, (service) => service.status, first.stateDir);
  assert.deepEqual(again.result, { enabled: false, state: "off" });
  assert.equal(net.published.length, 1);
  const on = await run(wiring, (service) => service.setEnabled(true), first.stateDir);
  assert.deepEqual(on.result, { enabled: true, state: "announcing" });
  assert.equal(net.published.length, 2);
  await rm(first.stateDir, { recursive: true, force: true });
});

test("serve --no-announce announces nothing, whatever the switch says", async () => {
  const net = standIn();
  const { result } = await run({ optionOff: true, host: async () => LAN, publisher: net.publisher }, (service) => service.setEnabled(true));
  assert.deepEqual(result, { enabled: true, state: "serve_option" });
  assert.equal(net.published.length, 0);
});

test("nothing is announced inside a container, with no responder answering for the name, or with no port to announce on", async () => {
  const net = standIn();
  const container = await run({ optionOff: false, host: async () => ({ ...LAN, inContainer: true }), publisher: net.publisher }, (service) => service.status);
  const unanswered = await run({ optionOff: false, host: async () => ({ ...LAN, responderName: null }), publisher: net.publisher }, (service) => service.status);
  const nowhere = await run({ optionOff: false, host: async () => ({ ...LAN, interfaces: [] }), publisher: net.publisher }, (service) => service.status);
  assert.deepEqual([container.result.state, unanswered.result.state, nowhere.result.state, net.published.length], ["container", "no_responder", "no_network", 0]);
});

test("a socket that fails after starting reads as failed, is withdrawn, and is tried again on the next pass", async () => {
  const net = standIn();
  const { result, logs } = await run({ optionOff: false, host: async () => LAN, publisher: net.publisher }, (service) =>
    Effect.gen(function* () {
      yield* service.status;
      net.fail("send EHOSTUNREACH");
      // Setting the switch re-plans at once, as the half-minute pass would.
      const after = yield* service.setEnabled(true);
      return { after, live: net.live() };
    }),
  );
  assert.deepEqual(result, { after: { enabled: true, state: "announcing" }, live: 1 });
  assert.equal(net.published.length, 2);
  assert.deepEqual(logs, ["Not announcing on the local network: send EHOSTUNREACH."]);
});

test("a failed start leaves the server working, says so once, and keeps nothing on the network", async () => {
  const refused = standIn(() => Promise.reject(new Error("bind EADDRINUSE 0.0.0.0:5353")));
  const { result, logs } = await run({ optionOff: false, host: async () => LAN, publisher: refused.publisher }, (service) =>
    Effect.gen(function* () {
      const first = yield* service.status;
      // Tried again on demand, it fails the same way and isn't logged again.
      const second = yield* service.setEnabled(true);
      return [first, second];
    }),
  );
  assert.deepEqual(result, [
    { enabled: true, state: "failed" },
    { enabled: true, state: "failed" },
  ]);
  assert.deepEqual(logs, ["Not announcing on the local network: bind EADDRINUSE 0.0.0.0:5353."]);
  assert.equal(refused.live(), 0);

  const thrown = await run(
    {
      optionOff: false,
      host: async () => LAN,
      publisher: () => {
        throw new Error("no sockets");
      },
    },
    (service) => service.status,
  );
  assert.deepEqual(thrown.result, { enabled: true, state: "failed" });
});

test("a host that can't be read announces nothing rather than failing", async () => {
  const net = standIn();
  const { result } = await run(
    {
      optionOff: false,
      host: async () => {
        throw new Error("no /sys");
      },
      publisher: net.publisher,
    },
    (service) => service.status,
  );
  assert.equal(result.state, "no_network");
  assert.equal(net.published.length, 0);
});

test("a moved network re-announces in the new place, and never two at once", async () => {
  const net = standIn();
  let interfaces = [port("en0")];
  await run({ optionOff: false, host: async () => ({ ...LAN, interfaces }), publisher: net.publisher }, (service) =>
    Effect.gen(function* () {
      yield* service.status;
      interfaces = [port("en1")];
      // Any switch change re-plans at once, as the half-minute check would.
      yield* service.setEnabled(true);
      assert.equal(net.live(), 1);
    }),
  );
  assert.deepEqual(
    net.published.map((entry) => entry.interfaces.map((one) => one.name)),
    [["en0"], ["en1"]],
  );
});

test("an unreadable switch counts as off and still reads, so the app keeps the row", async () => {
  const net = standIn();
  const stateDir = await mkdtemp(join(tmpdir(), "rbx-announce-"));
  await mkdir(join(stateDir, ".server"), { recursive: true });
  await writeFile(join(stateDir, ".server", "announce.json"), "{not json");
  const { result } = await run({ optionOff: false, host: async () => LAN, publisher: net.publisher }, (service) => service.status, stateDir);
  assert.deepEqual(result, { enabled: false, state: "unreadable" });
  assert.equal(net.published.length, 0);
  // Setting it again writes a good file.
  await run({ optionOff: false, host: async () => LAN, publisher: net.publisher }, (service) => service.setEnabled(false), stateDir);
  assert.deepEqual(JSON.parse(await readFile(join(stateDir, ".server", "announce.json"), "utf8")), { v: 1, enabled: false });
  await rm(stateDir, { recursive: true, force: true });
});

test("a port that can't be used doesn't silence the others, and is named", async () => {
  const partly = standIn(async () => [{ name: "en1", reason: "bind EADDRNOTAVAIL" }]);
  const { result, logs } = await run({ optionOff: false, host: async () => ({ ...LAN, interfaces: [port("en0"), port("en1")] }), publisher: partly.publisher }, (service) => service.status);
  assert.deepEqual(result, { enabled: true, state: "announcing", notOn: ["en1"] });
  assert.deepEqual(logs, ["Not announcing on en1: bind EADDRNOTAVAIL."]);
});

test("the announced name is the one the responder answers for, and one SSH can't reach says why", async () => {
  const net = standIn();
  await run({ optionOff: false, host: async () => ({ ...LAN, responderName: "example-2" }), publisher: net.publisher }, (service) => service.status);
  assert.equal(net.published[0]?.record.name, "example-2");
  const { result, logs } = await run({ optionOff: false, host: async () => ({ ...LAN, responderName: "localhost" }), publisher: net.publisher }, (service) => service.status);
  assert.equal(result.state, "no_name");
  assert.match(logs[0] ?? "", /name isn't one SSH could reach/);
});

test("a responder answering for the host name with a number it added is in the view, announcing or not, and goes once the name is back", async () => {
  const net = standIn();
  let responderName = "example-2";
  const wiring = { optionOff: false, host: async () => ({ ...LAN, responderName }), publisher: net.publisher };
  const renamed = { name: "example-2", usual: "example", responder: "avahi" } as const;
  const { result } = await run(wiring, (service) =>
    Effect.gen(function* () {
      const first = yield* service.status;
      const off = yield* service.setEnabled(false);
      responderName = "example";
      // Setting the switch plans again, as the half-minute pass would.
      const back = yield* service.setEnabled(true);
      return [first, off, back];
    }),
  );
  assert.deepEqual(result, [
    { enabled: true, state: "announcing", renamed },
    { enabled: false, state: "off", renamed },
    { enabled: true, state: "announcing" },
  ]);
});
