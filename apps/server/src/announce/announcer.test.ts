import assert from "node:assert/strict";
import type { RemoteInfo } from "node:dgram";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { mdnsPublisherWith, type UdpSocket } from "./announcer.ts";
import { announcementPacket } from "./packet.ts";

const record = { name: "example", port: 22, txt: { v: "1" } };
const lan = { name: "eth0", address: "192.168.1.10", netmask: "255.255.255.0" };
const wifi = { name: "wlan0", address: "10.0.0.5", netmask: "255.255.255.0" };
const hello = announcementPacket(record, false);
const goodbye = announcementPacket(record, true);

// A stand-in for a UDP socket: how it was set up, what it sent, and a way to hand it a packet.
class StandInSocket extends EventEmitter implements UdpSocket {
  readonly sent: Array<{ packet: Buffer; to: string }> = [];
  readonly setUp: Record<string, string | number | boolean> = {};
  closed = false;
  readonly bindError: Error | null;
  sendError: Error | null = null;
  // Called as each send is made, so a test can act in the middle of one.
  onSend: () => void = () => {};
  constructor(bindError: Error | null = null) {
    super();
    this.bindError = bindError;
  }
  bind(options: { port: number; address: string }, callback: () => void) {
    this.setUp.bound = `${options.address}:${options.port}`;
    if (this.bindError) queueMicrotask(() => this.emit("error", this.bindError));
    else queueMicrotask(callback);
  }
  addMembership(group: string, address: string) {
    this.setUp.joined = `${group} on ${address}`;
  }
  setMulticastInterface(address: string) {
    this.setUp.sendsFrom = address;
  }
  setMulticastTTL(ttl: number) {
    this.setUp.ttl = ttl;
  }
  setMulticastLoopback(on: boolean) {
    this.setUp.loopback = on;
  }
  send(packet: Buffer, port: number, address: string, callback: (error: Error | null) => void) {
    if (this.closed) throw new Error("Not running");
    this.sent.push({ packet, to: `${address}:${port}` });
    this.onSend();
    queueMicrotask(() => callback(this.sendError));
  }
  close(callback: () => void) {
    this.closed = true;
    callback();
  }
  // A closed socket hears nothing, as a real one.
  receive(packet: Buffer, address: string) {
    if (this.closed) return;
    const from: RemoteInfo = { address, family: "IPv4", port: 5353, size: packet.length };
    this.emit("message", packet, from);
  }
}

const QUERY = Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]), Buffer.from("\x0a_runnerbox\x04_tcp\x05local\x00\x00\x0c\x00\x01", "latin1")]);
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("each socket sends only out of its own port, to the mDNS group, with TTL 255, and says goodbye on stop", async () => {
  const socket = new StandInSocket();
  const published = mdnsPublisherWith(() => socket, "linux")(record, [lan]);
  assert.deepEqual(await published.ready, []);
  assert.deepEqual(socket.setUp, { bound: "224.0.0.251:5353", joined: "224.0.0.251 on 192.168.1.10", sendsFrom: "192.168.1.10", ttl: 255, loopback: true });
  assert.deepEqual(socket.sent, [{ packet: hello, to: "224.0.0.251:5353" }]);
  await published.stop();
  assert.deepEqual(socket.sent.at(-1), { packet: goodbye, to: "224.0.0.251:5353" });
  assert.equal(socket.closed, true);
});

test("on Linux it binds the group, leaving unicast to the system's responder; on macOS every address", async () => {
  for (const [platform, bound] of [["linux", "224.0.0.251:5353"], ["darwin", "0.0.0.0:5353"]] as const) {
    const socket = new StandInSocket();
    const published = mdnsPublisherWith(() => socket, platform)(record, [lan]);
    await published.ready;
    assert.equal(socket.setUp.bound, bound);
    await published.stop();
  }
});

test("a query from its own subnet gets the announcement again by multicast, at most once a second, and nothing else gets anything", async () => {
  const socket = new StandInSocket();
  const published = mdnsPublisherWith(() => socket, "linux")(record, [lan]);
  await published.ready;
  const before = socket.sent.length;
  // A guest behind a VM bridge, and a response, get nothing.
  socket.receive(QUERY, "192.168.122.50");
  socket.receive(hello, "192.168.1.20");
  await tick();
  assert.equal(socket.sent.length, before);
  socket.receive(QUERY, "192.168.1.20");
  socket.receive(QUERY, "192.168.1.21");
  await tick();
  assert.deepEqual(socket.sent.slice(before), [{ packet: hello, to: "224.0.0.251:5353" }]);
  await published.stop();
});

test("no interface is refused, since an empty list would mean none chosen", () => {
  assert.throws(() => mdnsPublisherWith(() => new StandInSocket())(record, []));
});

test("a port that can't be bound is named, and the others still announce", async () => {
  const sockets = [new StandInSocket(new Error("bind EADDRNOTAVAIL")), new StandInSocket()];
  let next = 0;
  const published = mdnsPublisherWith(() => sockets[next++]!, "linux")(record, [lan, wifi]);
  assert.deepEqual(await published.ready, [{ name: "eth0", reason: "bind EADDRNOTAVAIL" }]);
  assert.equal(sockets[0]!.sent.length, 0);
  assert.deepEqual(sockets[1]!.sent, [{ packet: hello, to: "224.0.0.251:5353" }]);
  await published.stop();
  assert.ok(sockets.every((socket) => socket.closed));
});

test("a port that binds but can't be set to send only out of itself never answers", async () => {
  const socket = new StandInSocket();
  socket.addMembership = () => {
    throw new Error("addMembership ENODEV");
  };
  const published = mdnsPublisherWith(() => socket, "linux")(record, [lan]);
  await assert.rejects(published.ready, /ENODEV/);
  // An error with no listener would be thrown.
  for (let more = 0; more < 2; more++) socket.emit("error", new Error("recvmsg ENETDOWN"));
  socket.receive(QUERY, "192.168.1.20");
  await published.stop();
  assert.deepEqual(socket.sent, []);
});

test("when no port can be bound, ready fails and stop still closes everything", async () => {
  const taken = new StandInSocket(new Error("bind EADDRINUSE 0.0.0.0:5353"));
  const published = mdnsPublisherWith(() => taken, "linux")(record, [lan]);
  await assert.rejects(published.ready, /EADDRINUSE/);
  await published.stop();
  assert.equal(taken.closed, true);
});

test("a port that binds but can't send is named with the send's own error, and alone it fails the start", async () => {
  const refused = () => {
    const socket = new StandInSocket();
    socket.sendError = new Error("send EPERM 224.0.0.251:5353");
    return socket;
  };
  const alone = mdnsPublisherWith(refused, "linux")(record, [lan]);
  await assert.rejects(alone.ready, /eth0: send EPERM/);
  await alone.stop();
  const sockets = [refused(), new StandInSocket()];
  let next = 0;
  const partly = mdnsPublisherWith(() => sockets[next++]!, "linux")(record, [lan, wifi]);
  assert.deepEqual(await partly.ready, [{ name: "eth0", reason: "send EPERM 224.0.0.251:5353" }]);
  // The refused port is set aside, so it doesn't restart the one that works.
  assert.equal(partly.problem(), null);
  await partly.stop();
});

test("a port that stops sending later is the publisher's problem", async () => {
  const socket = new StandInSocket();
  const published = mdnsPublisherWith(() => socket, "linux")(record, [lan]);
  await published.ready;
  socket.sendError = new Error("send ENETDOWN");
  socket.receive(QUERY, "192.168.1.20");
  await tick();
  assert.equal(published.problem(), "send ENETDOWN");
  await published.stop();
});

test("a stop during the first send leaves no timer behind and no send on a closed socket can throw", async () => {
  const socket = new StandInSocket();
  const published = mdnsPublisherWith(() => socket, "linux")(record, [lan]);
  let stopping: Promise<void> | null = null;
  socket.onSend = () => {
    socket.onSend = () => {};
    stopping = published.stop();
  };
  await published.ready;
  await stopping;
  const after = socket.sent.length;
  await new Promise((resolve) => setTimeout(resolve, 1_100));
  assert.equal(socket.sent.length, after);
  // Nothing was tried on the closed socket either: no timer outlived the stop.
  assert.equal(published.problem(), null);
});
