import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

// Why ssh failed, as desktop main decided it from ssh's output while it streamed, so the page
// never decides from text a server could have written. Only an error's message crosses Electron's
// IPC, so main sends this as a message: the marker, then the JSON. The page has its own words for
// every case. `line` is empty but for `remote`, where the host proved its key and the command run
// there failed: then it's one plain line of that command's.
export const SshRefusalKind = Schema.Literals([
  "changed_key",
  "unknown_host",
  "denied",
  "too_many_keys",
  "jump_host",
  "unresolved",
  "refused",
  "unreachable",
  "local_network",
  "closed",
  "timed_out",
  "no_program",
  "no_runnerbox",
  "remote",
  "other",
]);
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

// Text shown from outside the app: printable ASCII alone, so nothing can hide or reorder it, cut to length.
export const plainLine = (raw: string) => raw.replace(/[^\x20-\x7e]/g, "").trim().slice(0, SSH_REFUSAL_LINE_MAX);
