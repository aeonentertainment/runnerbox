// Straight to the responder, not the package's index, which also installs source-map-support
// for the whole process.
import { Responder } from "@homebridge/ciao/lib/Responder.js";
import type { AnnounceRecord } from "./record.ts";
import { SERVICE_TYPE } from "./record.ts";

// A record on the network: `ready` settles once it's announced or failed, and `stop` withdraws it,
// sending goodbyes, whether or not it got that far.
export type Published = { readonly ready: Promise<void>; readonly stop: () => Promise<void> };
export type Publisher = (record: AnnounceRecord, interfaces: ReadonlyArray<string>) => Published;

// ciao's responder: its sockets share UDP 5353 with a system responder, and listen only on
// `interfaces` (and loopback, which ciao always adds). IPv4 only, so no global IPv6 address goes
// into an address record.
export const ciaoPublisher: Publisher = (record, interfaces) => {
  // ciao takes an empty list to mean every interface.
  if (interfaces.length === 0) throw new Error("no interface to announce on");
  const responder = Responder.getResponder({ interface: [...interfaces], disableIpv6: true, advertiseIpv6: false });
  const ready = Promise.resolve().then(() =>
    responder
      .createService({
        name: record.name,
        type: SERVICE_TYPE,
        hostname: record.hostname,
        port: record.port,
        txt: { ...record.txt },
        restrictedAddresses: [...interfaces],
        disabledIpv6: true,
      })
      .advertise(),
  );
  // Shut down once: a responder is shared per options, and each getResponder takes one shutdown.
  let stopping: Promise<void> | null = null;
  return { ready, stop: () => (stopping ??= responder.shutdown()) };
};
