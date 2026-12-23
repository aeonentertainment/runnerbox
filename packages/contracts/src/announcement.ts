import * as Schema from "effect/Schema";

// Whether `serve` announces its machine on the local network, so the desktop app on another
// computer there lists it. Connecting still goes over SSH; the announcement only names the machine.
// `state` says what it's doing now: announcing, off by the owner's switch, off for this run by
// `serve --no-announce`, inside a container, with no local network to announce on, or failed.
export const AnnouncementState = Schema.Literals(["announcing", "off", "serve_option", "container", "no_network", "failed"]);
export type AnnouncementState = typeof AnnouncementState.Type;

export const Announcement = Schema.Struct({ enabled: Schema.Boolean, state: AnnouncementState });
export type Announcement = typeof Announcement.Type;

export class AnnouncementError extends Schema.TaggedError<AnnouncementError>()("AnnouncementError", { reason: Schema.Literal("unreadable") }) {
  override get message() {
    return "Couldn't read or write the announcement setting on the server.";
  }
}
