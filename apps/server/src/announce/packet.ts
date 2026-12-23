import type { AnnounceRecord } from "./record.ts";
import { SERVICE_TYPE } from "./record.ts";

// The one mDNS packet `serve` sends (RFC 6762, RFC 6763): an unsolicited response holding the
// service's PTR, SRV and TXT records and no address record, since this machine's own responder
// answers for `<name>.local`. With `goodbye`, every TTL is 0, which tells caches to drop them.

// RFC 6762 section 10: 120 seconds for records holding a host name, 75 minutes for the rest.
const HOST_TTL = 120;
const OTHER_TTL = 4500;
const IN = 0x0001;
// The SRV and TXT records are this machine's alone, so caches replace rather than add (section 10.2).
const CACHE_FLUSH = 0x8000;
const PTR = 12;
const TXT = 16;
const SRV = 33;

// The service's own label as it appears in any packet asking about it, lower-cased:
// `\x0a_runnerbox`. Alone, since a query naming several services may compress the `_tcp` after it.
export const SERVICE_BYTES = encodeName(SERVICE_TYPE).subarray(0, 11);

function encodeName(name: string) {
  const labels = `${name}.local`.split(".").map((label) => Buffer.from(label, "utf8"));
  return Buffer.concat([...labels.flatMap((label) => [Buffer.from([label.length]), label]), Buffer.from([0])]);
}

const u16 = (value: number) => {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16BE(value);
  return bytes;
};
const u32 = (value: number) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
};

const resource = (name: Buffer, type: number, cls: number, ttl: number, data: Buffer) => Buffer.concat([name, u16(type), u16(cls), u32(ttl), u16(data.length), data]);

export function announcementPacket(record: AnnounceRecord, goodbye: boolean) {
  const ttl = (seconds: number) => (goodbye ? 0 : seconds);
  const service = encodeName(SERVICE_TYPE);
  const instance = encodeName(`${record.name}.${SERVICE_TYPE}`);
  const txt = Buffer.concat(Object.entries(record.txt).map(([key, value]) => {
    const entry = Buffer.from(`${key}=${value}`, "utf8");
    return Buffer.concat([Buffer.from([entry.length]), entry]);
  }));
  const srv = Buffer.concat([u16(0), u16(0), u16(record.port), encodeName(record.name)]);
  // ID 0; a response (QR) with the authoritative answer bit; no questions; three answers.
  const header = Buffer.concat([u16(0), u16(0x8400), u16(0), u16(3), u16(0), u16(0)]);
  return Buffer.concat([
    header,
    resource(service, PTR, IN, ttl(OTHER_TTL), instance),
    resource(instance, SRV, IN | CACHE_FLUSH, ttl(HOST_TTL), srv),
    resource(instance, TXT, IN | CACHE_FLUSH, ttl(OTHER_TTL), txt),
  ]);
}

// Whether a packet received is a query (not a response) that names the service anywhere: one
// byte of its header and a search of its bytes, never a parse. Names compare without case.
export function asksForService(packet: Buffer) {
  if (packet.length < 12 || (packet[2]! & 0x80) !== 0) return false;
  return Buffer.from(packet.toString("latin1").toLowerCase(), "latin1").includes(SERVICE_BYTES);
}
