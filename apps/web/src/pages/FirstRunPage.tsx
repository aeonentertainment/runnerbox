import packageJson from "../../package.json" with { type: "json" };
import workspacePackage from "../../../../package.json" with { type: "json" };
import type { ReactNode } from "react";
import { CommandToCopy } from "../components/CommandToCopy.tsx";
import { ConnectRow } from "../components/ConnectRow.tsx";
import { HostedEmptyState } from "../components/HostedEmptyState.tsx";
import { PairForm } from "../components/PairForm.tsx";
import { Reading } from "../components/Reading.tsx";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader.tsx";
import { firstRun } from "../lib/firstRun.ts";
import { CHECK_COMMAND, installCommand, releaseRepository } from "../lib/serverUpdate.ts";
import { platform, platformChoice, platformKind } from "../platform.ts";
import { usePreferences } from "../state/preferences.ts";

const PAGE = firstRun({ kind: platformKind, platform });
// A release names the repository it came from, so the command fetches this app's own version. A
// build from a checkout names none, and says what to fetch instead.
const REPOSITORY = releaseRepository(import.meta.env.RUNNERBOX_RELEASE_REPO);
const RELEASED = REPOSITORY !== null && packageJson.version !== "0.0.0" ? { repository: REPOSITORY, version: packageJson.version } : null;
// The Node runnerbox.js needs, from the workspace's own `engines`, which the README matches.
const NODE = workspacePackage.engines.node.replace(/^>=/, "");

function Step({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  return (
    <li className="grid grid-cols-[1.125rem_minmax(0,1fr)] gap-x-2.5">
      <span className="text-muted-foreground tabular-nums">{number}</span>
      <div className="flex min-w-0 flex-col gap-2">
        <span className="font-medium">{title}</span>
        {children}
      </div>
    </li>
  );
}

// What the app shows before it has an environment. A hosted deploy that names a relay opens on
// signing in to it.
export function FirstRunPage() {
  const { relayUrl } = platformChoice;
  return relayUrl === undefined ? <SetupSteps /> : <HostedEmptyState relayUrl={relayUrl} />;
}

// Getting runnerbox onto a machine, starting it, and pairing with it, with Runnerbox Connect as an
// optional row under them. Nothing here needs an account. A hosted page with no relay can't help
// with the first two, so it says what the server needs instead.
function SetupSteps() {
  const setActive = usePreferences((state) => state.setActive);
  return (
    <div className="flex min-h-svh flex-col">
      <WorkspacePageHeader>
        <span className="font-semibold">Runnerbox</span>
      </WorkspacePageHeader>
      <Reading.Root className="gap-6 pt-2">
        <Reading.Header>
          <Reading.Title className="font-semibold text-[26px] leading-tight tracking-[-0.012em] max-sm:text-[22px]">Set up your first machine</Reading.Title>
          <Reading.Meta>A Linux machine with KVM, or a Mac with Apple silicon. No account needed.</Reading.Meta>
        </Reading.Header>
        {PAGE.setup === "note" ? (
          <>
            <p className="text-muted-foreground">
              Runnerbox runs on your machine, and this page reaches it at an HTTPS address, such as from tailscale serve.
              {RELEASED ? (
                <>
                  {" "}
                  <a
                    className="text-foreground underline decoration-foreground/30 underline-offset-3"
                    href={`https://github.com/${RELEASED.repository}/blob/v${RELEASED.version}/docs/web-setup.md#putting-serve-behind-https`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    How to give it one
                  </a>
                </>
              ) : null}
            </p>
            <section className="flex flex-col gap-2">
              <span className="font-medium">Pair this app with it.</span>
              <PairForm onPaired={setActive} layout="page" />
            </section>
          </>
        ) : (
          <ol className="flex flex-col gap-4.5">
            <Step number={1} title="Get runnerbox on the machine and check the download.">
              {RELEASED ? (
                <CommandToCopy command={installCommand(RELEASED.repository, RELEASED.version)} name="the install command" />
              ) : (
                <>
                  <span className="text-muted-foreground">This build doesn't name its releases. Download runnerbox.js and runnerbox.js.sha256 from one, then:</span>
                  <CommandToCopy command={CHECK_COMMAND} name="the check command" />
                </>
              )}
            </Step>
            <Step number={2} title="Start it. It prints a pairing code.">
              <CommandToCopy command="node runnerbox.js serve" name="the serve command" />
              <span className="text-muted-foreground">Needs Node {NODE} or newer.</span>
            </Step>
            <Step number={3} title="Pair this app with it.">
              <PairForm onPaired={setActive} layout="page" />
            </Step>
          </ol>
        )}
        <ConnectRow />
      </Reading.Root>
    </div>
  );
}
