import { Waiting } from "../../components/Waiting.tsx";
import { useAtomValue } from "@effect/atom-react";
import { RPC_METHODS } from "@runnerbox/contracts";
import { AccessGrid } from "../../components/settings/AccessGrid.tsx";
import { AnnouncementSetting } from "../../components/settings/AnnouncementSetting.tsx";
import { SettingsIntro } from "../../components/settings/SettingsIntro.tsx";
import { SettingsPageContainer } from "../../components/settings/settingsLayout.tsx";
import { useActiveEnvironment } from "../../hooks/useEnvironment.ts";
import { useMay } from "../../hooks/useMay.ts";
import { answerOf } from "../../lib/answer.ts";
import { appAtomRegistry } from "../../rpc/atomRegistry.ts";
import { sessionsAtom } from "../../state/access.ts";

// After T3 Code's authorized clients panel: every device and agent that can reach this
// environment and what each may do, and pairing another.
export function AccessSettings() {
  const { environment } = useActiveEnvironment();
  const environmentId = environment?.environmentId ?? "";
  const label = environment?.label ?? "this environment";
  const canManage = useMay(environmentId)(RPC_METHODS.accessSessions);
  // A session that can't manage access reads no machine, which never asks: the server would refuse.
  const sessions = answerOf(useAtomValue(sessionsAtom(canManage ? environmentId : "")));
  if (!canManage) {
    return (
      <SettingsPageContainer>
        <SettingsIntro>Seeing and changing who can reach {label} needs a session that manages access. Pair again by address or over SSH for one.</SettingsIntro>
      </SettingsPageContainer>
    );
  }
  if (!sessions.data) return <Waiting failed={sessions.isError} />;
  return (
    <SettingsPageContainer>
      <SettingsIntro>Every app and agent that can reach {label}, and what each may do.</SettingsIntro>
      <AccessGrid key={environmentId} environmentId={environmentId} label={label} sessions={sessions.data} onChanged={() => appAtomRegistry.refresh(sessionsAtom(environmentId))} />
      <AnnouncementSetting key={`announce-${environmentId}`} environmentId={environmentId} label={label} />
    </SettingsPageContainer>
  );
}
