// A pairing the server or this browser no longer holds; only pairing again brings it back.
export const PAIRING_ENDED: ReadonlySet<string> = new Set(["unauthorized", "pairing_ended", "pairing_lost"]);
