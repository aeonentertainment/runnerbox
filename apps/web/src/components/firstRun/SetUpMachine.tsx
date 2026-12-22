import packageJson from "../../../package.json" with { type: "json" };
import workspacePackage from "../../../../../package.json" with { type: "json" };
import { CHECK_COMMAND, installCommand, releaseRepository } from "../../lib/serverUpdate.ts";
import { CommandToCopy } from "../CommandToCopy.tsx";

// A release names the repository it came from, so the command fetches this app's own version. A
// build from a checkout names none, and says what to fetch instead.
const REPOSITORY = releaseRepository(import.meta.env.RUNNERBOX_RELEASE_REPO);
const RELEASED = REPOSITORY !== null && packageJson.version !== "0.0.0" ? { repository: REPOSITORY, version: packageJson.version } : null;
// The Node runnerbox.js needs, from the workspace's own `engines`, which the README matches.
const NODE = workspacePackage.engines.node.replace(/^>=/, "");

// Getting runnerbox onto a machine and starting it, behind the first-run page's quiet link. Each
// command stays on one line, as a terminal shows it.
export function SetUpMachine() {
  return (
    <div className="flex w-full min-w-0 flex-col gap-4 text-left">
      <p className="text-muted-foreground">A Linux machine with KVM, or a Mac with Apple silicon. No account needed.</p>
      <div className="flex flex-col gap-2">
        <span className="font-medium">Get runnerbox on the machine and check the download.</span>
        {RELEASED ? (
          <CommandToCopy oneLine command={installCommand(RELEASED.repository, RELEASED.version)} name="the install command" />
        ) : (
          <>
            <span className="text-muted-foreground">This build doesn't name its releases. Download runnerbox.js and runnerbox.js.sha256 from one, then:</span>
            <CommandToCopy oneLine command={CHECK_COMMAND} name="the check command" />
          </>
        )}
      </div>
      <div className="flex flex-col gap-2">
        <span className="font-medium">Start it. It prints a pairing code to type above.</span>
        <CommandToCopy oneLine command="node runnerbox.js serve" name="the serve command" />
        <span className="text-muted-foreground">Needs Node {NODE} or newer.</span>
      </div>
    </div>
  );
}
