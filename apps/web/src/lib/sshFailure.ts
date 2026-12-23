import { readSshRefusal, SSH_REFUSAL_LINE_MAX } from "@runnerbox/client-runtime";

// Why an SSH attempt failed, from the case desktop main decided while ssh's output streamed. The
// page never reads ssh's output for a case itself, since a server's banner is part of it, and shows
// at most one plain line of it.
export type SshFailure =
  | { readonly kind: "not_allowed"; readonly command: string }
  | { readonly kind: "changed_key"; readonly command: string }
  | { readonly kind: "jump_host" | "local_network" | "other"; readonly line: string };

type Route = { readonly host: string; readonly sshPort: number | null };

// A host shown in a command as typed when it's plain, and in single quotes when a shell could read
// any of it otherwise, as an IPv6 address's brackets.
const shellWord = (word: string) => (/^[\w.@-]+$/.test(word) ? word : `'${word}'`);
const portArg = (sshPort: number | null) => (sshPort === null || sshPort === 22 ? "" : `-p ${sshPort} `);

// `ssh-copy-id` asks to trust the host and for the password once, then installs this computer's key.
export const copyIdCommand = ({ host, sshPort }: Route) => `ssh-copy-id ${portArg(sshPort)}${shellWord(host)}`;
// Plain `ssh`, which shows ssh's own warning about a changed key in the person's terminal.
export const sshCommand = ({ host, sshPort }: Route) => `ssh ${portArg(sshPort)}${shellWord(host)}`;

// The last line of a message that isn't a refusal, such as the app's own, kept to one plain line.
const oneLine = (text: string) =>
  (text.trim().split(/\r?\n/).at(-1) ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, "")
    .slice(0, SSH_REFUSAL_LINE_MAX);

export function readSshFailure(message: string, route: Route): SshFailure {
  const refusal = readSshRefusal(message);
  if (refusal === null) return { kind: "other", line: oneLine(message) };
  switch (refusal.kind) {
    case "changed_key":
      return { kind: "changed_key", command: sshCommand(route) };
    case "unknown_host":
    case "denied":
      return { kind: "not_allowed", command: copyIdCommand(route) };
    case "jump_host":
    case "local_network":
    case "other":
      return { kind: refusal.kind, line: oneLine(refusal.line) };
  }
}
