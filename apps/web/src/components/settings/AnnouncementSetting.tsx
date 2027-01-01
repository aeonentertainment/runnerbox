import { useAtomSet, useAtomValue } from "@effect/atom-react";
import type { AnnouncementState } from "@runnerbox/contracts";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";
import { renamedNotice } from "../../lib/renamedNotice.ts";
import { runtime } from "../../runtime.ts";
import { announcementAtom } from "../../state/announcement.ts";
import { CommandToCopy } from "../CommandToCopy.tsx";
import { Switch } from "../ui/switch.tsx";
import { SettingsRow, SettingsSection } from "./settingsLayout.tsx";

const SAID: Record<AnnouncementState, string> = {
  announcing: "The runnerbox app on another computer on this network lists it. Connecting still needs SSH.",
  off: "Off. Other computers on this network don't see it.",
  serve_option: "Off for this run: serve was started with --no-announce.",
  container: "Off: the server runs inside a container.",
  no_network: "Not shown: no network port it announces on right now. A bond, VLAN or bridged port isn't used.",
  no_responder: "Not shown: nothing here answered for its .local name. On Linux, install or start avahi-daemon.",
  no_name: "Not shown: its .local name isn't one SSH could reach.",
  failed: "It couldn't announce here. It tries again every 30 seconds. Connecting over SSH still works.",
  unreadable: "Off: its setting couldn't be read. Turning it on or off saves it again.",
};

// One row under Access: whether the machine names itself on its local network.
export function AnnouncementSetting({ environmentId, label }: { environmentId: string; label: string }) {
  const view = Option.getOrNull(AsyncResult.value(useAtomValue(announcementAtom(environmentId))));
  const show = useAtomSet(announcementAtom(environmentId));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  if (view === null) return null;
  const turn = (enabled: boolean) => {
    setError(null);
    setSaving(true);
    runtime
      .run(environmentId, (client) => client["server.setAnnouncement"]({ enabled }))
      .then(show)
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "That didn't work."))
      .finally(() => setSaving(false));
  };
  const renamed = renamedNotice(view);
  return (
    <SettingsSection title="Local network">
      <SettingsRow
        title={`Show ${label} on this network`}
        description={view.notOn === undefined ? SAID[view.state] : `${SAID[view.state]} Not on ${view.notOn.join(", ")}: it couldn't be used.`}
        status={error ? <span className="text-destructive">{error}</span> : undefined}
        control={<Switch checked={view.enabled} disabled={saving || view.state === "serve_option"} onCheckedChange={turn} aria-label={`Show ${label} on this network`} />}
      >
        {/* Gone by itself once the responder answers for the usual name again. */}
        {renamed === null ? null : (
          <div className="flex max-w-2xl flex-col gap-2 pt-2 pb-2">
            <p className="text-pretty text-muted-foreground text-xs leading-normal">{renamed.words}</p>
            {renamed.command === null ? null : <CommandToCopy command={renamed.command} name="the command to get the name back" oneLine />}
          </div>
        )}
      </SettingsRow>
    </SettingsSection>
  );
}
