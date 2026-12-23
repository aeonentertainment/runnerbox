import type { AnnounceWiring } from "../announce/Announcement.ts";

// A machine named `example` on one local network, whose announcement always starts and goes
// nowhere, so the fixture server shows the switch announcing without touching a real network.
export const fakeAnnounceWiring: AnnounceWiring = {
  optionOff: false,
  host: async () => ({ inContainer: false, responderName: "example", interfaces: [{ name: "en0", address: "192.168.1.20", netmask: "255.255.255.0" }] }),
  publisher: () => ({ ready: Promise.resolve([]), stop: async () => {}, problem: () => null }),
};
