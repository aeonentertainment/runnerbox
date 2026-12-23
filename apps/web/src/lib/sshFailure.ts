// What ssh's own words say went wrong, for the two failures a new computer meets first and the one
// that must never be softened. The desktop runs ssh with BatchMode, so it neither asks to trust an
// unknown host nor for a password: both end with this computer not let in, which one command fixes.
// A changed host key could be someone in the middle, so it's shown as ssh says it, with no fix.
export type SshFailure =
  | { readonly kind: "not_allowed"; readonly host: string; readonly command: string }
  | { readonly kind: "changed_key"; readonly warning: string }
  | { readonly kind: "other"; readonly line: string };

const CHANGED = /REMOTE HOST IDENTIFICATION HAS CHANGED|POSSIBLE DNS SPOOFING|host key for \S+ has changed/i;
const UNKNOWN = /Host key verification failed\.|No \S+ host key is known for/;
const DENIED = /Permission denied \(/;

// A host shown in a command as typed when it's plain, and in single quotes when a shell could read
// any of it otherwise, as an IPv6 address's brackets.
const shellWord = (word: string) => (/^[\w.@-]+$/.test(word) ? word : `'${word}'`);

// `ssh-copy-id` asks to trust the host and for the password once, then installs this computer's key.
export const copyIdCommand = (host: string, sshPort: number | null) => `ssh-copy-id ${sshPort === null || sshPort === 22 ? "" : `-p ${sshPort} `}${shellWord(host)}`;

export function readSshFailure(output: string, route: { readonly host: string; readonly sshPort: number | null }): SshFailure {
  const text = output.trim();
  if (CHANGED.test(text)) return { kind: "changed_key", warning: text };
  if (UNKNOWN.test(text) || DENIED.test(text)) return { kind: "not_allowed", host: route.host, command: copyIdCommand(route.host, route.sshPort) };
  return { kind: "other", line: text.split(/\r?\n/).at(-1) ?? text };
}
