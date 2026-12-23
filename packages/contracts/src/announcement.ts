import * as Schema from "effect/Schema";

// Whether `serve` announces its machine on the local network, so the desktop app on another
// computer there lists it. Connecting still goes over SSH; the announcement only names the machine.
// `state` says what it's doing now: announcing; off by the owner's switch, or for this run by
// `serve --no-announce`; inside a container; no network port it announces on; no responder on this
// machine to say the name it answers for (Avahi on Linux), so a listed row couldn't connect; a name
// SSH couldn't reach; failed; or the switch's file unreadable, which counts as off until the switch
// is set again. `notOn` names chosen ports that couldn't be used while it announces on the rest.
export const AnnouncementState = Schema.Literals(["announcing", "off", "serve_option", "container", "no_network", "no_responder", "no_name", "failed", "unreadable"]);
export type AnnouncementState = typeof AnnouncementState.Type;

export const Announcement = Schema.Struct({ enabled: Schema.Boolean, state: AnnouncementState, notOn: Schema.optionalKey(Schema.Array(Schema.String)) });
export type Announcement = typeof Announcement.Type;

export class AnnouncementError extends Schema.TaggedError<AnnouncementError>()("AnnouncementError", { reason: Schema.Literal("unreadable") }) {
  override get message() {
    return "Couldn't read or write the announcement setting on the server.";
  }
}
