import type { SshRoute } from "@runnerbox/client-runtime";

// Today's defaults for a server reached over SSH: its port there, and how to run its CLI.
export const SSH_DEFAULTS = { remotePort: "4517", serverCommand: "node ~/runnerbox/runnerbox.js" } as const;

// The SSH options the pairing form always had, offered only once an SSH pairing has failed, and
// only for the host (`forHost`, ssh's destination) that pairing was for.
export type SshOptions = { readonly forHost: string; readonly sshPort: string; readonly remotePort: string; readonly serverCommand: string; readonly code: string };

// What the field holds when it reads as an SSH host.
type SshInput = { readonly host: string; readonly name: string; readonly sshPort: number | null };

// A port typed in the options: a number, null when left empty, or undefined when it isn't one.
const portOf = (text: string) => {
  if (text.trim() === "") return null;
  const port = Number(text.trim());
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : undefined;
};

// The options a failed pairing over `route` leaves showing, to change for the next try.
export const optionsAfterFailure = (route: SshRoute): SshOptions => ({
  forHost: route.host,
  sshPort: route.sshPort === null ? "" : String(route.sshPort),
  remotePort: String(route.remotePort),
  serverCommand: route.serverCommand,
  code: "",
});

// The options once the field changes: gone when it no longer names their host, so nothing typed for
// one host applies to another; and a port typed in the field becomes the options' SSH port, so the
// two never disagree.
export function optionsAfterTyping(options: SshOptions | null, input: SshInput | null): SshOptions | null {
  if (options === null || input === null || input.host !== options.forHost) return null;
  return input.sshPort === null ? options : { ...options, sshPort: String(input.sshPort) };
}

// The route and code an SSH pairing will really use: the options where they're for this host,
// today's defaults otherwise. The line under the field names what this returns.
export function planSsh(input: SshInput, options: SshOptions | null): { readonly route: SshRoute; readonly code: string | null } | { readonly problem: string } {
  const own = options !== null && options.forHost === input.host ? options : null;
  const sshPort = own === null ? input.sshPort : portOf(own.sshPort);
  const remotePort = portOf(own?.remotePort ?? SSH_DEFAULTS.remotePort);
  if (sshPort === undefined || remotePort === undefined || remotePort === null) return { problem: "Ports are whole numbers from 1 to 65535." };
  const serverCommand = own?.serverCommand.trim() || SSH_DEFAULTS.serverCommand;
  const code = own !== null && own.code.trim() !== "" ? own.code.trim() : null;
  return { route: { kind: "ssh", host: input.host, sshPort, remotePort, serverCommand }, code };
}
