import type { AnnouncementState } from "@runnerbox/contracts";
import type { AnnounceInterface } from "./interfaces.ts";
import { type AnnounceRecord, announceRecord } from "./record.ts";

// What `serve` should be announcing now, from the owner's switch, the `--no-announce` option and
// what the machine looks like. Re-planned every half minute, since a laptop changes networks.
// `responderName` is the name this machine's own mDNS responder answers for, as it says itself
// (Avahi on Linux, mDNSResponder on macOS), or null when there's none to ask: that name, as
// `<name>.local`, is what the app connects to. `responder` says which answered, and `hostName` is
// the machine's own host name, which the responder's name usually is.
export type HostFacts = {
  readonly inContainer: boolean;
  readonly hostName: string | null;
  readonly responderName: string | null;
  readonly responder: "avahi" | "mdnsresponder" | null;
  readonly interfaces: ReadonlyArray<AnnounceInterface>;
};

export type Plan =
  | { readonly kind: "announce"; readonly record: AnnounceRecord; readonly interfaces: ReadonlyArray<AnnounceInterface> }
  | { readonly kind: "quiet"; readonly state: Exclude<AnnouncementState, "announcing" | "failed" | "unreadable"> };

export function announcePlan(input: { readonly enabled: boolean; readonly optionOff: boolean; readonly host: HostFacts }): Plan {
  if (input.optionOff) return { kind: "quiet", state: "serve_option" };
  if (!input.enabled) return { kind: "quiet", state: "off" };
  // Inside a container no other computer could reach it over SSH as this name anyway.
  if (input.host.inContainer) return { kind: "quiet", state: "container" };
  if (input.host.interfaces.length === 0) return { kind: "quiet", state: "no_network" };
  // Nothing would answer for `<name>.local`, so a listed row couldn't connect.
  if (input.host.responderName === null) return { kind: "quiet", state: "no_responder" };
  const record = announceRecord(input.host.responderName);
  if (record === null) return { kind: "quiet", state: "no_name" };
  return { kind: "announce", record, interfaces: input.host.interfaces };
}

// Two plans that announce the same thing in the same places share a key, so nothing restarts.
export const planKey = (plan: Plan) => (plan.kind === "announce" ? JSON.stringify([plan.record, plan.interfaces]) : null);
