import { dirname, join } from "node:path";
import { INIT_INSTALL } from "./init-paths.ts";

// deploy/runnerbox@.service, word for word, for a machine without it; a test keeps the two the same.
export const UNIT_TEMPLATE = `# Runs one install as a user service: systemctl --user enable --now runnerbox@<name>
# Expects a release's runnerbox.js at ~/runnerbox/runnerbox.js and its config at ~/.config/runnerbox/<name>.json.
# Run \`loginctl enable-linger\` once so it starts at boot without a login.
# \`node\` must be on the user service manager's PATH, which a version manager's shell setup doesn't reach.
# Stopping or restarting drains: no new runners, waiting ones removed, busy jobs finish, then \`up\`
# exits. KillMode=mixed signals only \`up\`, so its SSH sessions to busy jobs aren't cut, and the
# timeout covers a long job.
[Unit]
Description=runnerbox runners (%i)

[Service]
WorkingDirectory=%h/runnerbox
ExecStart=/usr/bin/env node runnerbox.js up --config %E/runnerbox/%i.json
Restart=always
RestartSec=30
KillMode=mixed
TimeoutStopSec=30min

[Install]
WantedBy=default.target
`;

export const SERVICE = `runnerbox@${INIT_INSTALL}.service`;

// A path as systemd reads it, where % starts a specifier.
const literal = (value: string) => value.replaceAll("%", "%%");
// One word of ExecStart in systemd's quoting: double quotes, with \\ and " escaped.
const word = (value: string) => `"${literal(value).replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

// Where the template and init's drop-in go, in the user's systemd folder.
export const servicePaths = (units: string) => ({ template: join(units, "runnerbox@.service"), dropIn: join(units, `${SERVICE}.d`, "init.conf") });

// Pins the node and runnerbox.js init ran with, so the service doesn't depend on PATH, and the
// config init wrote. The template's other settings, such as draining on stop, stay as they are.
export const dropIn = ({ node, file }: { node: string; file: string }, config: string) =>
  `# Written by runnerbox init: the node, runnerbox.js and config it set up.
[Service]
WorkingDirectory=${literal(dirname(file))}
ExecStart=
ExecStart=${[node, file, "up", "--config", config].map(word).join(" ")}
`;
