import { Link } from "@tanstack/react-router";
import packageJson from "../../package.json" with { type: "json" };
import { useAtomValue } from "@effect/atom-react";
import { isUnderway, serverIsBehind } from "../lib/serverUpdate.ts";
import { ServerUpdateCommand } from "./ServerUpdateCommand.tsx";
import { ServerBehindNotice, UpdateRunNotice, useUpdateRun } from "./ServerUpdateNotice.tsx";
import { Button } from "./ui/button.tsx";
import { useActiveEnvironment } from "../hooks/useEnvironment.ts";
import { answerOf } from "../lib/answer.ts";
import { runtime } from "../runtime.ts";
import { aboutAtom } from "../state/serverStatus.ts";
import type { RootSearch } from "../lib/search.ts";

const APP_VERSION = packageJson.version;
// A pairing the server or this browser no longer holds; only pairing again brings it back.
const PAIR_AGAIN = new Set(["unauthorized", "pairing_ended", "pairing_lost"]);

// Shown while the active environment is offline, or runs a server older than this app, or is
// updating. Whatever was loaded stays on screen below it. An update's restart drops the socket on
// purpose, so while one runs its line stands in for the disconnected one.
export function ConnectionNotice() {
  const { environment, connection } = useActiveEnvironment();
  const run = useUpdateRun(environment?.environmentId ?? "");
  const about = answerOf(useAtomValue(aboutAtom(environment?.environmentId ?? "")));
  const serverVersion = about.data?.serverVersion ?? null;
  // A finished run's line gives way to the offline one, which has the reason and Retry.
  if (environment && run && (isUnderway(run) || connection?.status === "connected")) return <UpdateRunNotice environment={environment} run={run} appVersion={APP_VERSION} />;
  if (environment && connection?.status === "connected" && serverVersion !== null && serverIsBehind(APP_VERSION, serverVersion)) {
    return <ServerBehindNotice environment={environment} serverVersion={serverVersion} appVersion={APP_VERSION} />;
  }
  if (!environment || connection?.status !== "disconnected") return null;
  // A server that answered About before the drop answered the pages too, and they keep it.
  const cached = about.data !== undefined;
  return (
    <div className="mx-3 flex shrink-0 flex-col gap-1.5 rounded-lg bg-surface px-3 py-1.5">
      <div className="flex items-center gap-3">
        <span className="text-destructive">{connection.message}</span>
        <span className="text-muted-foreground">
          {connection.retryAt === null ? "Not retrying." : "Retrying on its own."}
          {cached ? " Showing what was loaded before." : " Check that the machine is on and runnerbox runs there."}
        </span>
        <span className="flex-1" />
        {PAIR_AGAIN.has(connection.reason) ? (
          <Link to="/settings/connections" search={(previous: RootSearch) => previous} className="text-foreground">
            Forget it and pair again
          </Link>
        ) : (
          <Button variant="secondary" size="xs" onClick={() => runtime.reconnect(environment.environmentId)}>
            Retry now
          </Button>
        )}
      </div>
      {connection.reason === "incompatible" && APP_VERSION !== "0.0.0" ? (
        <>
          <span className="text-muted-foreground">If the server is older than this app, update it on that machine, then retry. If it's newer, update this app in Settings, About.</span>
          <ServerUpdateCommand appVersion={APP_VERSION} />
        </>
      ) : null}
    </div>
  );
}
