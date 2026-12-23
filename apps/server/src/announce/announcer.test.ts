import assert from "node:assert/strict";
import type { RemoteInfo } from "node:dgram";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { mdnsPublisherWith, type UdpSocket } from "./announcer.ts";
import { announcementPacket } from "./packet.ts";

const record = { name: "example", port: 22, txt: { v: "1" } };
const lan = { name: "eth0", address: "192.168.1.10", netmask: "255.255.255.0" };
const hello = announcementPacket(record, false);
const goodbye = announcementPacket(record, true);

// A stand-in for a UDP socket: what it joined and sent, and a way to hand it a packet.
class StandInSocket extends EventEmitter implements UdpSocket {
  readonly sent: Array<{ packet: Buffer; to: string }> = [];
  joined: string | null = null;
  closed = false;
  readonly bindError: Error | null;
  constructor(bindError: Error | null = null) {
    super();
    this.bindError = bindError;
  }
  bind(_options: { port: number; address: string }, callback: () => void) {
    if (this.bindError) queueMicrotask(() => this.emit("error", this.bindError));
    else queueMicrotask(callback);
  }
  addMembership(_group: string, address: string) {
    this.joined = address;
  }
  setMulticastInterface() {}
  setMulticastTTL() {}
  setMulticastLoopback() {}
  send(packet: Buffer, port: number, address: string, callback: (error: Error | null) => void) {
    this.sent.push({ packet, to: `${address}:${port}` });
    queueMicrotask(() => callback(null));
  }
  close(callback: () => void) {
    this.closed = true;
    callback();
  }
  receive(packet: Buffer, address: string) {
    const from: RemoteInfo = { address, family: "IPv4", port: 5353, size: packet.length };
    this.emit("message", packet, from);
  }
}

const QUERY = Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]), Buffer.from("\x0a_runnerbox\x04_tcp\x05local\x00\x00\x0c\x00\x01", "latin1")]);
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("it joins and sends only on the chosen interface, to the mDNS group, and says goodbye on stop", async () => {
  const socket = new StandInSocket();
  const published = mdnsPublisherWith(() => socket)(record, [lan]);
  await published.ready;
  assert.equal(socket.joined, "192.168.1.10");
  assert.deepEqual(socket.sent, [{ packet: hello, to: "224.0.0.251:5353" }]);
  await published.stop();
  assert.deepEqual(socket.sent.at(-1), { packet: goodbye, to: "224.0.0.251:5353" });
  assert.equal(socket.closed, true);
});

test("a query from its own subnet gets the announcement again by multicast, at most once a second, and nothing else gets anything", async () => {
  const socket = new StandInSocket();
  const published = mdnsPublisherWith(() => socket)(record, [lan]);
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

test("a port that can't be bound fails ready, reads as unhealthy, and stop still closes everything", async () => {
  const taken = new StandInSocket(new Error("bind EADDRINUSE 0.0.0.0:5353"));
  const published = mdnsPublisherWith(() => taken)(record, [lan]);
  await assert.rejects(published.ready, /EADDRINUSE/);
  assert.equal(published.healthy(), false);
  await published.stop();
  assert.equal(taken.closed, true);
  assert.equal(taken.sent.length, 0);
});

test("a send that fails reads as unhealthy", async () => {
  const socket = new StandInSocket();
  socket.send = (packet, port, address, callback) => queueMicrotask(() => callback(new Error("send EHOSTUNREACH")));
  const published = mdnsPublisherWith(() => socket)(record, [lan]);
  await published.ready;
  await tick();
  assert.equal(published.healthy(), false);
  await published.stop();
});
