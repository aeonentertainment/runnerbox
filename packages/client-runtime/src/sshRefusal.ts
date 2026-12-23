import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

// Why ssh refused, as desktop main decided it from ssh's output while it streamed, so the page
// never decides from text a server could have written. Only an error's message crosses Electron's
// IPC, so main sends this as a message: the marker, then the JSON. `line` is one plain line of
// ssh's output for the cases that show one, and empty for a changed host key, whose output the
// page never shows.
export const SshRefusalKind = Schema.Literals(["changed_key", "unknown_host", "denied", "jump_host", "local_network", "other"]);
export type SshRefusalKind = typeof SshRefusalKind.Type;
export const SSH_REFUSAL_LINE_MAX = 200;
export const SshRefusal = Schema.Struct({ kind: SshRefusalKind, line: Schema.String.check(Schema.isMaxLength(SSH_REFUSAL_LINE_MAX)) });
export type SshRefusal = typeof SshRefusal.Type;

const MARKER = "runnerbox-ssh-refusal:";
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(SshRefusal));

export const sshRefusalMessage = (refusal: SshRefusal) => `${MARKER}${JSON.stringify(refusal)}`;

// The refusal a message carries, or null for any other message.
export function readSshRefusal(message: string): SshRefusal | null {
  if (!message.startsWith(MARKER)) return null;
  return Option.getOrNull(decode(message.slice(MARKER.length)));
}
