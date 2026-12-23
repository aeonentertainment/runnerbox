import { useAtomSet, useAtomValue } from "@effect/atom-react";
import type { AnnouncementState } from "@runnerbox/contracts";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";
import { runtime } from "../../runtime.ts";
import { announcementAtom } from "../../state/announcement.ts";
import { Switch } from "../ui/switch.tsx";
import { SettingsRow, SettingsSection } from "./settingsLayout.tsx";

const SAID: Record<AnnouncementState, string> = {
  announcing: "The runnerbox app on another computer on this network lists it. Connecting still needs SSH.",
  off: "Off. Other computers on this network don't see it.",
  serve_option: "Off for this run: serve was started with --no-announce.",
  container: "Off: the server runs inside a container.",
  no_network: "Not on a local network right now. It announces once it is.",
  failed: "It couldn't announce here. Connecting over SSH still works.",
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
  return (
    <SettingsSection title="Local network">
      <SettingsRow
        title={`Show ${label} on this network`}
        description={SAID[view.state]}
        status={error ? <span className="text-destructive">{error}</span> : undefined}
        control={<Switch checked={view.enabled} disabled={saving || view.state === "serve_option"} onCheckedChange={turn} aria-label={`Show ${label} on this network`} />}
      />
    </SettingsSection>
  );
}
