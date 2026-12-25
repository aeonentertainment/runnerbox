import { isAbsolute, join } from "node:path";

// The one install `runnerbox init` sets up, by name. It names the runner config, its token file, the
// service and the runners on GitHub.
export const INIT_INSTALL = "runnerbox";

type Env = { readonly [name: string]: string | undefined };

// XDG's rule: a relative or missing variable falls back to the default under the home folder.
const xdg = (env: Env, name: string, home: string, fallback: string) => {
  const configured = env[name];
  return configured && isAbsolute(configured) ? configured : join(home, fallback);
};

// Every file `runnerbox init` writes, where docs/linux-runners.md puts them, so the manual steps and
// init describe the same machine.
export function initPaths(home: string, env: Env = process.env) {
  const configHome = xdg(env, "XDG_CONFIG_HOME", home, ".config");
  const config = join(configHome, "runnerbox");
  const vmDir = join(xdg(env, "XDG_DATA_HOME", home, ".local/share"), "runnerbox", "vm");
  return {
    config,
    // What init was told, so a second run continues without asking again.
    answers: join(config, "init.json"),
    // What init made, for --undo.
    made: join(config, "init-made.json"),
    // Where a runnerbox.js run from a temporary folder is kept for the service.
    lastingCli: join(xdg(env, "XDG_DATA_HOME", home, ".local/share"), "runnerbox", "runnerbox.js"),
    key: join(config, "vm_key"),
    vmConfig: join(config, "vm.json"),
    vmDir,
    knownHosts: join(vmDir, "known_hosts"),
    runnerConfig: join(config, `${INIT_INSTALL}.json`),
    token: join(config, `${INIT_INSTALL}.token`),
    // The user's systemd units, where the service goes.
    units: join(configHome, "systemd", "user"),
  };
}

export type InitPaths = ReturnType<typeof initPaths>;
