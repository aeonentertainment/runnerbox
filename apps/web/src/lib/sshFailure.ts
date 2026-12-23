import { plainLine, readSshRefusal, type SshRefusal } from "@runnerbox/client-runtime";

// A failure of ssh's as main decided it, or `app` for a message of the app's own, such as a host
// that isn't one, kept to its last plain line.
export type SshFailure = SshRefusal | { readonly kind: "app"; readonly line: string };

export const readSshFailure = (message: string): SshFailure => readSshRefusal(message) ?? { kind: "app", line: plainLine(message.trim().split(/\r?\n/).at(-1) ?? "") };

type Route = { readonly host: string; readonly sshPort: number | null };

// A host shown in a command as typed when it's plain, and in single quotes when a shell could read
// any of it otherwise, as an IPv6 address's brackets.
const shellWord = (word: string) => (/^[\w.@-]+$/.test(word) ? word : `'${word}'`);
const portArg = (sshPort: number | null) => (sshPort === null || sshPort === 22 ? "" : `-p ${sshPort} `);

// `ssh-copy-id` asks to trust the host and for the password once, then installs this computer's key.
export const copyIdCommand = ({ host, sshPort }: Route) => `ssh-copy-id ${portArg(sshPort)}${shellWord(host)}`;
// Plain `ssh`, which says in the person's terminal why a failure the app has no words for happened.
export const sshCommand = ({ host, sshPort }: Route) => `ssh ${portArg(sshPort)}${shellWord(host)}`;
