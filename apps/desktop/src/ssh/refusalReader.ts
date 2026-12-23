import { SSH_REFUSAL_LINE_MAX, type SshRefusal } from "@runnerbox/client-runtime";

// Reads ssh's stderr as it streams and decides why ssh refused, before anything is cut, so a long
// server banner can't push the deciding line out. A server's banner reaches stderr too, so any
// line may be the server's words: a changed host key wins over every other case and its output is
// never passed on, and any other case passes on at most one plain line.

const CHANGED = /REMOTE HOST IDENTIFICATION HAS CHANGED|POSSIBLE DNS SPOOFING|host key for \S+ has changed/i;
const UNKNOWN = /Host key verification failed\.|No \S+ host key is known for/;
const DENIED = /Permission denied \(/;
// With ProxyJump, a failure at the jump host closes the inner connection this way.
const JUMP = /Connection closed by UNKNOWN port/;
const NO_ROUTE = /No route to host/;
// Lines that say what ended it, kept over a closing "Disconnected from ..." or a banner's last line.
const USEFUL = /Too many authentication failures|Could not resolve hostname|Connection refused|Connection timed out|Operation timed out|No route to host|Network is unreachable|Connection reset|command not found|No such file or directory/;
// Control characters, and the invisible marks that could reorder or hide text.
const UNSEEN = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;
// A line longer than this is read in pieces rather than held whole.
const MOST_HELD = 8192;

export const plainLine = (raw: string) => raw.replace(UNSEEN, "").trim().slice(0, SSH_REFUSAL_LINE_MAX);

export function sshRefusalReader(platform: NodeJS.Platform) {
  let partial = "";
  const seen = { changed: false, unknown: false, denied: false, jump: false, noRoute: "", useful: "", last: "" };
  const look = (raw: string) => {
    const line = plainLine(raw);
    if (line === "") return;
    seen.last = line;
    if (CHANGED.test(raw) || CHANGED.test(line)) seen.changed = true;
    if (UNKNOWN.test(line)) seen.unknown = true;
    if (DENIED.test(line)) seen.denied = true;
    if (JUMP.test(line)) seen.jump = true;
    if (NO_ROUTE.test(line)) seen.noRoute = line;
    if (USEFUL.test(line)) seen.useful = line;
  };
  return {
    push(chunk: string) {
      partial += chunk;
      const lines = partial.split(/\r?\n|\r/);
      partial = lines.pop() ?? "";
      for (const line of lines) look(line);
      if (partial.length > MOST_HELD) {
        look(partial);
        partial = "";
      }
    },
    // `fallback` is said when ssh printed nothing.
    end(fallback: string): SshRefusal {
      look(partial);
      partial = "";
      const line = seen.useful || seen.last || plainLine(fallback);
      if (seen.changed) return { kind: "changed_key", line: "" };
      if (seen.jump) return { kind: "jump_host", line };
      if (seen.unknown) return { kind: "unknown_host", line: "" };
      if (seen.denied) return { kind: "denied", line: "" };
      // macOS answers this way when Local Network access is refused, for ssh as for the browse.
      if (seen.noRoute !== "" && platform === "darwin") return { kind: "local_network", line: seen.noRoute };
      return { kind: "other", line };
    },
  };
}
