import { createSocket, type RemoteInfo } from "node:dgram";
import type { AnnounceInterface } from "./interfaces.ts";
import { announcementPacket, asksForService } from "./packet.ts";
import type { AnnounceRecord } from "./record.ts";

// Sends the announcement on each chosen interface, and nothing else: one UDP socket per interface,
// sharing port 5353 with this machine's own responder, sending only to 224.0.0.251 out of that
// interface. It sends at start, a second later, then every minute, and goodbyes on stop. A query
// that names the service, from an address inside that interface's subnet, gets the same multicast
// again, at most once a second, so a browser that opens later isn't kept waiting. Nothing received
// is parsed, kept, logged or echoed, and nothing is ever sent to whoever asked, so a guest on a VM
// bridge, or a spoofed source, gets nothing.

export type Published = {
  // Settles once every socket is bound and joined, or fails with why one couldn't be.
  readonly ready: Promise<void>;
  // Sends goodbyes and closes the sockets.
  readonly stop: () => Promise<void>;
  // False once any socket has failed to send or reported an error.
  readonly healthy: () => boolean;
};
export type Publisher = (record: AnnounceRecord, interfaces: ReadonlyArray<AnnounceInterface>) => Published;

const GROUP = "224.0.0.251";
const PORT = 5353;
const AGAIN_MS = 1_000;
const EVERY_MS = 60_000;
const ANSWER_GAP_MS = 1_000;

// The part of a UDP socket the announcer uses, so a test can stand in for the network.
export type UdpSocket = {
  bind(options: { port: number; address: string }, callback: () => void): unknown;
  addMembership(group: string, address: string): void;
  setMulticastInterface(address: string): void;
  setMulticastTTL(ttl: number): unknown;
  setMulticastLoopback(on: boolean): unknown;
  send(packet: Buffer, port: number, address: string, callback: (error: Error | null) => void): void;
  close(callback: () => void): unknown;
  on(event: "message", listener: (packet: Buffer, from: RemoteInfo) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  once(event: "error", listener: (error: Error) => void): unknown;
  off(event: "error", listener: (error: Error) => void): unknown;
};
const openSocket = (): UdpSocket => createSocket({ type: "udp4", reuseAddr: true });

const toNumber = (address: string) => address.split(".").reduce((sum, part) => sum * 256 + Number(part), 0);
export const inSubnet = (address: string, iface: AnnounceInterface) => {
  const mask = toNumber(iface.netmask);
  return (toNumber(address) & mask) >>> 0 === (toNumber(iface.address) & mask) >>> 0;
};

function sender(socket: UdpSocket, iface: AnnounceInterface, hello: Buffer, failed: (error: Error) => void) {
  let answeredAt = 0;
  const send = (packet: Buffer) => new Promise<void>((resolve) => socket.send(packet, PORT, GROUP, (error) => (error ? failed(error) : undefined, resolve())));
  const bound = new Promise<void>((resolve, reject) => {
    socket.once("error", reject);
    socket.bind({ port: PORT, address: "0.0.0.0" }, () => {
      try {
        socket.addMembership(GROUP, iface.address);
        socket.setMulticastInterface(iface.address);
        // RFC 6762 section 11: 255, so a receiver can tell the packet came from its own link.
        socket.setMulticastTTL(255);
        // So a browser on this machine sees it too.
        socket.setMulticastLoopback(true);
        socket.off("error", reject);
        socket.on("error", failed);
        resolve();
      } catch (error) {
        reject(error);
      }
    });
  });
  socket.on("message", (packet, from) => {
    if (from.family !== "IPv4" || !inSubnet(from.address, iface) || !asksForService(packet)) return;
    const now = Date.now();
    if (now - answeredAt < ANSWER_GAP_MS) return;
    answeredAt = now;
    void send(hello);
  });
  // A socket that failed to bind may already be closed, which `close` reports by throwing.
  const close = () =>
    new Promise<void>((resolve) => {
      try {
        socket.close(() => resolve());
      } catch {
        resolve();
      }
    });
  return { bound, send, close };
}

export const mdnsPublisherWith = (open: () => UdpSocket): Publisher => (record, interfaces) => {
  if (interfaces.length === 0) throw new Error("no interface to announce on");
  let healthy = true;
  let stopped = false;
  const timers: Array<ReturnType<typeof setTimeout>> = [];
  const hello = announcementPacket(record, false);
  const senders = interfaces.map((iface) => sender(open(), iface, hello, () => (healthy = false)));
  const sendAll = () => Promise.all(senders.map((one) => one.send(hello)));
  const ready = Promise.all(senders.map((one) => one.bound)).then(async () => {
    if (stopped) return;
    await sendAll();
    // Unref'd: the server's listeners keep it running, and these never should.
    timers.push(setTimeout(() => void sendAll(), AGAIN_MS).unref(), setInterval(() => void sendAll(), EVERY_MS).unref());
  });
  // Catches a failed bind here too, so it's never unhandled; `ready` still reports it to whoever awaits.
  ready.catch(() => (healthy = false));
  let stopping: Promise<void> | null = null;
  const stop = () =>
    (stopping ??= (async () => {
      stopped = true;
      for (const timer of timers) clearTimeout(timer);
      const goodbye = announcementPacket(record, true);
      // Every socket that bound says goodbye, whatever else failed.
      await Promise.all(senders.map((one) => one.bound.then(() => one.send(goodbye), () => undefined)));
      await Promise.all(senders.map((one) => one.close()));
    })());
  return { ready, stop, healthy: () => healthy };
};

export const mdnsPublisher = mdnsPublisherWith(openSocket);
