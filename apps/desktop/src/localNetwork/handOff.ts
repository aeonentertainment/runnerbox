import { isSshHost } from "@runnerbox/client-runtime";

// The host the Local Network screen had typed, carried across one relaunch as a launch argument,
// so it lives only in that launch's arguments and nowhere on disk. Anyone who can start the app can
// pass one too, so it only fills in the first page's field; nothing connects until Enter.

const FLAG = "--runnerbox-connect-host=";
const MOST = 255;

// The arguments to relaunch with: these, without an earlier hand-off, and `host`. Null when `host`
// isn't an SSH host.
export function relaunchArgs(args: ReadonlyArray<string>, host: string): string[] | null {
  if (!isSshHost(host) || host.length > MOST) return null;
  return [...args.filter((arg) => !arg.startsWith(FLAG)), `${FLAG}${host}`];
}

// The host this launch was handed, given out once.
export function handOff(args: ReadonlyArray<string>) {
  const given = args.findLast((arg) => arg.startsWith(FLAG))?.slice(FLAG.length);
  let host = given !== undefined && isSshHost(given) && given.length <= MOST ? given : null;
  return {
    take() {
      const taken = host;
      host = null;
      return taken;
    },
  };
}
