import { useAtomValue } from "@effect/atom-react";
import type { SavedEnvironment } from "@runnerbox/client-runtime";
import { RPC_METHODS } from "@runnerbox/contracts";
import { Link } from "@tanstack/react-router";
import { X } from "lucide-react";
import { useStore } from "zustand";
import { useActiveEnvironment } from "../hooks/useEnvironment.ts";
import { useMay } from "../hooks/useMay.ts";
import { useServerCapabilityState } from "../hooks/useServerCapabilities.ts";
import { answerOf } from "../lib/answer.ts";
import type { RootSearch } from "../lib/search.ts";
import { BLOCKED_WORDS, isUnderway, needsCommand, serverVersionWords, SIGNATURE_WORDS, underwayLine, type UpdateRun } from "../lib/serverUpdate.ts";
import { runtime } from "../runtime.ts";
import { releaseSignatureAtom, updateStatusAtom } from "../state/serverStatus.ts";
import { dismissUpdate, startUpdate, useServerUpdates } from "../state/serverUpdates.ts";
import { ServerUpdateCommand } from "./ServerUpdateCommand.tsx";
import { Button } from "./ui/button.tsx";

const NOTICE = "mx-3 flex shrink-0 flex-col gap-1 rounded-lg bg-surface px-3 py-1.5";

// Whether this device may update the server, and if not, the one line that says why. No Connect
// session manages the server, an admin's included; a device paired without `access:write` can't either.
export function useUpdateAccess(environment: SavedEnvironment) {
  const route = useStore(runtime.store, (state) => {
    const connection = state.connections[environment.environmentId];
    return connection?.status === "connected" ? connection.route : undefined;
  });
  const may = useMay(environment.environmentId);
  if (route?.kind === "connect") return "Updating needs a device paired by address or SSH. A Connect session can't manage the server.";
  if (!may(RPC_METHODS.serverUpdate)) return "This device was paired without the right to manage the server, so it can't update it.";
  return null;
}

// What stops this app's release from being installed from here, if its signature does:
// `pending` until a server that checks has said. Null when nothing does, including on an older
// server that doesn't check signatures.
export function useReleaseSignature(appVersion: string, enabled: boolean) {
  const { capabilities } = useServerCapabilityState();
  const environmentId = useActiveEnvironment().environment?.environmentId ?? "";
  const asking = enabled && capabilities.checkRelease;
  // Not asking reads no machine, which never asks.
  const check = answerOf(useAtomValue(releaseSignatureAtom({ environmentId: asking ? environmentId : "", version: appVersion })));
  const signature = check.data?.signature;
  if (asking && check.data === undefined && !check.isError) return "pending" as const;
  return signature === "missing" || signature === "invalid" ? signature : null;
}

export const useUpdateRun = (environmentId: string) => useServerUpdates((state) => state.runs[environmentId]);

// The line for an update this app started, from the click to how it ended.
export function UpdateRunNotice({ environment, run, appVersion }: { environment: SavedEnvironment; run: UpdateRun; appVersion: string }) {
  const environmentId = environment.environmentId;
  if (isUnderway(run)) {
    return (
      <div className={NOTICE}>
        <span>{underwayLine(run, environment.label)}</span>
        {run.step === "downloading" && run.total !== null ? (
          <span className="block h-0.5 overflow-hidden rounded-full bg-secondary">
            <span className="block h-full bg-foreground" style={{ width: `${Math.round((run.received / run.total) * 100)}%` }} />
          </span>
        ) : null}
      </div>
    );
  }
  const dismiss = (
    <Button variant="ghost-muted" size="icon-xs" aria-label="Dismiss" onClick={() => dismissUpdate(environmentId)}>
      <X />
    </Button>
  );
  const retry = (
    <Button variant="secondary" size="xs" onClick={() => void startUpdate(environmentId, appVersion)}>
      Try again
    </Button>
  );
  if (run.step === "done") {
    return (
      <div className={NOTICE}>
        <div className="flex items-center gap-3">
          <span className="flex-1">
            <span className="text-success">Done, now on {run.version}.</span> <span className="text-muted-foreground">Runners move to it when they restart.</span>
          </span>
          <Link to="/settings/about" search={(previous: RootSearch) => previous} className="text-foreground text-xs underline underline-offset-2">
            Runners
          </Link>
          {dismiss}
        </div>
      </div>
    );
  }
  const [headline, detail] =
    run.step === "rolled-back"
      ? ["The new version didn't start, so the old one is running again.", run.reason]
      : run.step === "lost"
        ? [`The server on ${environment.label} hasn't come back yet. It may still be starting.`, null]
        : ["The update didn't start.", run.detail];
  return (
    <div className={NOTICE}>
      <div className="flex items-center gap-3">
        <span className={run.step === "lost" ? "flex-1" : "flex-1 text-destructive"}>{headline}</span>
        {run.step === "lost" ? null : retry}
        {dismiss}
      </div>
      {detail ? <span className="text-muted-foreground">{detail}</span> : null}
    </div>
  );
}

// A connected server older than this app: Update when it can update itself, the command when
// it's too old to, and the reason when something holds it back.
export function ServerBehindNotice({ environment, serverVersion, appVersion }: { environment: SavedEnvironment; serverVersion: string; appVersion: string }) {
  const { capabilities, known } = useServerCapabilityState();
  const denied = useUpdateAccess(environment);
  const status = answerOf(useAtomValue(updateStatusAtom(denied === null ? environment.environmentId : "")));
  const unsigned = useReleaseSignature(appVersion, capabilities.serverUpdate && denied === null);
  const running = `The server on ${environment.label} runs ${serverVersionWords(serverVersion)}`;
  const behind = `${running}, older than this app (${appVersion}).`;
  // Until the server says what it answers, neither Update nor the command: it may be either.
  if (!known) return <div className={NOTICE}>{behind}</div>;
  if (!capabilities.serverUpdate) {
    return (
      <div className={NOTICE}>
        <span>{running}, too old to update from here. Run this on that machine once. After that, Update works from this app.</span>
        <ServerUpdateCommand appVersion={appVersion} />
      </div>
    );
  }
  if (unsigned === "missing" || unsigned === "invalid") {
    return (
      <div className={NOTICE}>
        <span>{behind}</span>
        <span className="text-muted-foreground">{SIGNATURE_WORDS[unsigned]}</span>
        {unsigned === "missing" ? <ServerUpdateCommand appVersion={appVersion} /> : null}
      </div>
    );
  }
  const blocker = status.data?.blocker ?? null;
  const why = denied ?? (blocker === null ? null : BLOCKED_WORDS[blocker]);
  return (
    <div className={NOTICE}>
      <div className="flex items-center gap-3">
        <span className="flex-1">{behind}</span>
        {blocker === "checkout" ? null : (
          // Disabled, it's grey as well as faded, so it never reads as the thing to press.
          <Button size="xs" variant={why === null ? "default" : "secondary"} disabled={why !== null || !status.isSuccess || unsigned === "pending"} onClick={() => void startUpdate(environment.environmentId, appVersion)}>
            Update
          </Button>
        )}
      </div>
      {why ? <span className="text-muted-foreground">{why}</span> : null}
      {denied === null && needsCommand(blocker) ? <ServerUpdateCommand appVersion={appVersion} /> : null}
    </div>
  );
}
