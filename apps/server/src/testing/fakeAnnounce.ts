import type { AnnounceWiring } from "../announce/Announcement.ts";

// A machine with the host name `example` on one local network, whose announcement always starts and
// goes nowhere, so the fixture server shows the switch announcing without touching a real network.
// `renamed` has its Avahi answer for `example-2`, as after a name conflict.
export const fakeAnnounceWiring = (renamed: boolean): AnnounceWiring => ({
  optionOff: false,
  host: async () => ({
    inContainer: false,
    hostName: "example",
    responderName: renamed ? "example-2" : "example",
    responder: "avahi",
    interfaces: [{ name: "en0", address: "192.168.1.20", netmask: "255.255.255.0" }],
  }),
  publisher: () => ({ ready: Promise.resolve([]), stop: async () => {}, problem: () => null }),
});
