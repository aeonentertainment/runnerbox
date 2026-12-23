import type { AnnouncementState } from "@runnerbox/contracts";
import type { AnnounceInterface } from "./interfaces.ts";
import type { AnnounceRecord } from "./record.ts";

// What `serve` should be announcing now, from the owner's switch, the `--no-announce` option and
// what the machine looks like. Re-planned every half minute, since a laptop changes networks.
// `systemResponder` says whether this machine's own mDNS responder (Avahi, systemd-resolved or
// mDNSResponder) is running: it's what answers for `<name>.local`, which the app connects to.
export type HostFacts = {
  readonly inContainer: boolean;
  readonly record: AnnounceRecord | null;
  readonly systemResponder: boolean;
  readonly interfaces: ReadonlyArray<AnnounceInterface>;
};

export type Plan =
  | { readonly kind: "announce"; readonly record: AnnounceRecord; readonly interfaces: ReadonlyArray<AnnounceInterface> }
  | { readonly kind: "quiet"; readonly state: Exclude<AnnouncementState, "announcing" | "unreadable"> };

export function announcePlan(input: { readonly enabled: boolean; readonly optionOff: boolean; readonly host: HostFacts }): Plan {
  if (input.optionOff) return { kind: "quiet", state: "serve_option" };
  if (!input.enabled) return { kind: "quiet", state: "off" };
  // Inside a container no other computer could reach it over SSH as this name anyway.
  if (input.host.inContainer) return { kind: "quiet", state: "container" };
  if (input.host.record === null) return { kind: "quiet", state: "failed" };
  // Nothing would answer for `<name>.local`, so a listed row couldn't connect.
  if (!input.host.systemResponder) return { kind: "quiet", state: "no_responder" };
  if (input.host.interfaces.length === 0) return { kind: "quiet", state: "no_network" };
  return { kind: "announce", record: input.host.record, interfaces: input.host.interfaces };
}

// Two plans that announce the same thing in the same places share a key, so nothing restarts.
export const planKey = (plan: Plan) => (plan.kind === "announce" ? JSON.stringify([plan.record, plan.interfaces]) : null);
