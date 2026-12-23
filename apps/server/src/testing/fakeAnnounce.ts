import type { AnnounceWiring } from "../announce/Announcement.ts";
import { announceRecord } from "../announce/record.ts";

// A machine named `example` on one local network, whose announcement always starts and goes
// nowhere, so the fixture server shows the switch announcing without touching a real network.
export const fakeAnnounceWiring: AnnounceWiring = {
  optionOff: false,
  host: () => ({ inContainer: false, record: announceRecord("example", true), interfaces: ["en0"] }),
  publisher: () => ({ ready: Promise.resolve(), stop: async () => {} }),
};
