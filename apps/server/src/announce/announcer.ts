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
// bridge, or a spoofed source, gets nothing. On Linux the socket binds the group's address, so
// unicast meant for the system's responder still reaches it; macOS delivers nothing to a socket
// bound that way, so there it binds every address.

export type Published = {
  // Settles once the announcement has gone out on every port that could be used, with the ports
  // that couldn't bind or send and why, or fails when none could.
  readonly ready: Promise<ReadonlyArray<{ readonly name: string; readonly reason: string }>>;
  // Sends goodbyes and closes the sockets.
  readonly stop: () => Promise<void>;
  // Why a port in use stopped sending, or null while every one sends.
  readonly problem: () => string | null;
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

function sender(socket: UdpSocket, iface: AnnounceInterface, bindAddress: string, hello: Buffer) {
  let problem: string | null = null;
  const failed = (error: Error) => void (problem ??= error.message);
  let answeredAt = Number.NEGATIVE_INFINITY;
  // Never throws or rejects: a socket closed meanwhile throws from `send`, which counts as a failure.
  const send = (packet: Buffer) =>
    new Promise<void>((resolve) => {
      try {
        socket.send(packet, PORT, GROUP, (error) => {
          if (error) failed(error);
          resolve();
        });
      } catch (error) {
        failed(error instanceof Error ? error : new Error(String(error)));
        resolve();
      }
    });
  const answer = (packet: Buffer, from: RemoteInfo) => {
    if (from.family !== "IPv4" || !inSubnet(from.address, iface) || !asksForService(packet)) return;
    const now = performance.now();
    if (now - answeredAt < ANSWER_GAP_MS) return;
    answeredAt = now;
    void send(hello);
  };
  const bound = new Promise<void>((resolve, reject) => {
    socket.once("error", reject);
    socket.bind({ port: PORT, address: bindAddress }, () => {
      try {
        socket.addMembership(GROUP, iface.address);
        // What keeps the packets on this port and no other.
        socket.setMulticastInterface(iface.address);
        // RFC 6762 section 11: 255, so a receiver can tell the packet came from its own link.
        socket.setMulticastTTL(255);
        // So a browser on this machine sees it too.
        socket.setMulticastLoopback(true);
        socket.off("error", reject);
        socket.on("error", failed);
        // Only once it can send nowhere but this port.
        socket.on("message", answer);
        resolve();
      } catch (error) {
        reject(error);
      }
    });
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
  return { name: iface.name, bound, send, close, problem: () => problem };
}

const reasonOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export const mdnsPublisherWith =
  (open: () => UdpSocket, platform: NodeJS.Platform = process.platform): Publisher =>
  (record, interfaces) => {
    if (interfaces.length === 0) throw new Error("no interface to announce on");
    let stopped = false;
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    const hello = announcementPacket(record, false);
    const senders = interfaces.map((iface) => sender(open(), iface, platform === "linux" ? GROUP : "0.0.0.0", hello));
    let working: typeof senders = [];
    const ready = Promise.all(
      senders.map(async (one) => {
        try {
          await one.bound;
        } catch (cause) {
          return { one, reason: reasonOf(cause) };
        }
        if (!stopped) await one.send(hello);
        // Bound but couldn't send, as when a firewall or macOS's Local Network privacy refuses it.
        return { one, reason: one.problem() };
      }),
    ).then((started) => {
      const unused = started.flatMap(({ one, reason }) => (reason === null ? [] : [{ name: one.name, reason }]));
      working = started.flatMap(({ one, reason }) => (reason === null ? [one] : []));
      if (working.length === 0) throw new Error(unused.map((port) => `${port.name}: ${port.reason}`).join("; "));
      const sendAll = () => void Promise.all(working.map((one) => one.send(hello)));
      // A stop during the first send has cleared the timers already, so none is set after it.
      // Unref'd: the server's listeners keep it running, and these never should.
      if (!stopped) timers.push(setTimeout(sendAll, AGAIN_MS).unref(), setInterval(sendAll, EVERY_MS).unref());
      return unused;
    });
    // Handled here too, so a failed start is never unhandled; `ready` still reports it to whoever awaits.
    ready.catch(() => undefined);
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
    return { ready, stop, problem: () => working.map((one) => one.problem()).find((problem) => problem !== null) ?? null };
  };

export const mdnsPublisher = mdnsPublisherWith(openSocket);
