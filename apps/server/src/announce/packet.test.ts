import assert from "node:assert/strict";
import { test } from "node:test";
import { announcementPacket, asksForService } from "./packet.ts";

const record = { name: "example", port: 22, txt: { v: "1" } };

// The answers in a response with no compression, read back as (name, type, class, ttl, data).
function answers(packet: Buffer) {
  const name = (at: number) => {
    const labels: string[] = [];
    while (packet[at]! !== 0) {
      labels.push(packet.subarray(at + 1, at + 1 + packet[at]!).toString());
      at += packet[at]! + 1;
    }
    return { text: labels.join("."), end: at + 1 };
  };
  const read = [];
  let at = 12;
  for (let index = 0; index < packet.readUInt16BE(6); index++) {
    const owner = name(at);
    at = owner.end;
    const length = packet.readUInt16BE(at + 8);
    read.push({ name: owner.text, type: packet.readUInt16BE(at), cls: packet.readUInt16BE(at + 2), ttl: packet.readUInt32BE(at + 4), data: packet.subarray(at + 10, at + 10 + length) });
    at += 10 + length;
  }
  assert.equal(at, packet.length);
  return read;
}

test("the announcement is a response with the PTR, SRV and TXT records, SSH's port and v=1, and no address", () => {
  const packet = announcementPacket(record, false);
  assert.deepEqual([packet.readUInt16BE(0), packet.readUInt16BE(2), packet.readUInt16BE(4), packet.readUInt16BE(6)], [0, 0x8400, 0, 3]);
  const [ptr, srv, txt] = answers(packet);
  assert.deepEqual([ptr!.name, ptr!.type, ptr!.cls, ptr!.ttl], ["_runnerbox._tcp.local", 12, 1, 4500]);
  assert.equal(ptr!.data.toString("latin1"), "\x07example\x0a_runnerbox\x04_tcp\x05local\x00");
  assert.deepEqual([srv!.name, srv!.type, srv!.cls, srv!.ttl], ["example._runnerbox._tcp.local", 33, 0x8001, 120]);
  assert.equal(srv!.data.toString("hex"), `000000000016${Buffer.from("\x07example\x05local\x00", "latin1").toString("hex")}`);
  assert.deepEqual([txt!.type, txt!.cls, txt!.ttl, txt!.data.toString("latin1")], [16, 0x8001, 4500, "\x03v=1"]);
});

test("a goodbye is the same records with every TTL 0", () => {
  assert.deepEqual(
    answers(announcementPacket(record, true)).map((answer) => answer.ttl),
    [0, 0, 0],
  );
});

// A query for PTR _runnerbox._tcp.local, as a browser sends it.
const query = (name: string, flags = 0) => {
  const labels = Buffer.concat([...name.split(".").flatMap((label) => [Buffer.from([label.length]), Buffer.from(label)]), Buffer.from([0])]);
  const header = Buffer.alloc(12);
  header.writeUInt16BE(flags, 2);
  header.writeUInt16BE(1, 4);
  return Buffer.concat([header, labels, Buffer.from([0, 12, 0, 1])]);
};

test("a query naming the service, in any case, asks for it; a response, another service or a scrap doesn't", () => {
  assert.equal(asksForService(query("_runnerbox._tcp.local")), true);
  assert.equal(asksForService(query("_RunnerBox._TCP.local")), true);
  assert.equal(asksForService(query("_runnerbox._tcp.local", 0x8400)), false);
  assert.equal(asksForService(announcementPacket(record, false)), false);
  assert.equal(asksForService(query("_ssh._tcp.local")), false);
  assert.equal(asksForService(Buffer.from("_runnerbox")), false);
});

test("a query for several services, whose later names point back at the first's _tcp, still asks for it", () => {
  const first = query("_ssh._tcp.local");
  // `_tcp` starts after the 12-byte header and `_ssh`'s 5 bytes.
  const second = Buffer.from("\x0a_runnerbox\xc0\x11\x00\x0c\x00\x01", "latin1");
  assert.equal(asksForService(Buffer.concat([first, second])), true);
});
