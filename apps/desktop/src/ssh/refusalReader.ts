import { plainLine, type SshRefusal, type SshRefusalKind } from "@runnerbox/client-runtime";

// Reads ssh's stderr as it streams and decides why ssh failed, before anything is cut, so a long
// server banner can't push the deciding line out. Any line may be the server's words, even one
// sent before its host key is checked, so they can pick a case but none is passed on. The one
// exception is a command that ran there and failed, which takes a host that proved its key.

// The host's key isn't the one known for it, or was revoked. Wins over every other case.
const CHANGED = /REMOTE HOST IDENTIFICATION HAS CHANGED|POSSIBLE DNS SPOOFING|host key for \S+ has changed|REVOKED HOST KEY DETECTED|host key for \S+ (?:is marked as|was) revoked/i;
// What ssh says as it gives up. The last line that matches decides, and on it the first case here.
const CASES: ReadonlyArray<readonly [SshRefusalKind, RegExp]> = [
  ["denied", /Permission denied \(/],
  ["unknown_host", /Host key verification failed\.|No \S+ host key is known for/],
  // With ProxyJump, a failure at the jump host closes the inner connection this way.
  ["jump_host", /Connection closed by UNKNOWN port/],
  ["too_many_keys", /Too many authentication failures/],
  ["unresolved", /Could not resolve hostname/],
  // macOS answers this way when Local Network access is refused, for ssh as for the browse.
  ["local_network", /connect to host .+: No route to host/],
  ["refused", /connect to host .+: Connection refused/],
  ["unreachable", /connect to host .+: (?:Connection timed out|Operation timed out|Network is unreachable|Host is down)|Connection timed out during banner exchange/],
  ["closed", /Connection (?:closed|reset) by|kex_exchange_identification/],
];
const NO_MODULE = /Error: Cannot find module '/;
// Node's own trailer and stack, which say less than the error above them.
const NOISE = /^(?:Node\.js v\d|at |[{}^]|code: |requireStack: )/;
const ERROR = /^\w*Error(?: \[\w+\])?: /;
// A line longer than this is read in pieces that overlap, rather than held whole.
const MOST_HELD = 8192;
const OVERLAP = 512;

// How ssh ended: by its own failure, by the app's timeout, or with the exit code of the command it
// ran there, which ssh passes on (255 is its own).
export type SshEnd = "ssh_failed" | "timed_out" | { readonly remoteExit: number };

export function sshRefusalReader(platform: NodeJS.Platform) {
  let partial = "";
  let changed = false;
  let noModule = false;
  let kind: SshRefusalKind = "other";
  let last = "";
  let error = "";
  const look = (line: string) => {
    if (CHANGED.test(line)) changed = true;
    if (NO_MODULE.test(line)) noModule = true;
    kind = CASES.find(([, pattern]) => pattern.test(line))?.[0] ?? kind;
    const plain = plainLine(line);
    if (plain === "" || NOISE.test(plain)) return;
    last = plain;
    if (ERROR.test(plain)) error = plain;
  };
  const decide = (how: SshEnd): SshRefusalKind => {
    if (changed) return "changed_key";
    if (how === "timed_out") return "timed_out";
    if (how !== "ssh_failed") return how.remoteExit === 127 ? "no_program" : noModule ? "no_runnerbox" : "remote";
    return kind === "local_network" && platform !== "darwin" ? "unreachable" : kind;
  };
  return {
    push(chunk: string) {
      partial += chunk;
      const lines = partial.split(/\r?\n|\r/);
      partial = lines.pop() ?? "";
      for (const line of lines) look(line);
      if (partial.length > MOST_HELD) {
        look(partial);
        partial = partial.slice(-OVERLAP);
      }
    },
    end(how: SshEnd): SshRefusal {
      look(partial);
      partial = "";
      const decided = decide(how);
      return { kind: decided, line: decided === "remote" ? error || last : "" };
    },
  };
}
