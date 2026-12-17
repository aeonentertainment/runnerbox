import { useAtomValue } from "@effect/atom-react";
import { RPC_METHODS } from "@runnerbox/contracts";
import { NewPairingCode } from "../../components/settings/NewPairingCode.tsx";
import { RevokeSession } from "../../components/settings/RevokeSession.tsx";
import { SettingsIntro } from "../../components/settings/SettingsIntro.tsx";
import { SettingsPageContainer, SettingsSection } from "../../components/settings/settingsLayout.tsx";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../components/ui/table.tsx";
import { useActiveEnvironment } from "../../hooks/useEnvironment.ts";
import { useMay } from "../../hooks/useMay.ts";
import { accessWords } from "../../lib/accessPresets.ts";
import { answerOf } from "../../lib/answer.ts";
import { formatAge } from "../../lib/format.ts";
import { appAtomRegistry } from "../../rpc/atomRegistry.ts";
import { sessionsAtom } from "../../state/access.ts";

// After T3 Code's authorized clients panel: every device and agent that can reach this
// environment, what each may do and when it was last seen, and pairing another.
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
  const refresh = () => appAtomRegistry.refresh(sessionsAtom(environmentId));
  return (
    <SettingsPageContainer width="wide">
      <SettingsIntro>Every app and agent that can reach {label}, and what each may do.</SettingsIntro>
      <SettingsSection title="Paired" headerAction={<NewPairingCode environmentId={environmentId} label={label} onWaiting={refresh} />}>
        <div className="px-1 sm:px-2">
          <Table className="text-[13px]">
            <TableHeader className="[&_tr]:border-0">
              <TableRow className="text-muted-foreground hover:bg-transparent [&_th]:h-8 [&_th]:font-normal [&_th]:text-muted-foreground">
                <TableHead>Name</TableHead>
                <TableHead className="w-full">May</TableHead>
                <TableHead>Seen</TableHead>
                <TableHead className="sr-only">Revoke</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(sessions.data ?? []).map((session) => {
                const { short, each } = accessWords(session.scopes);
                return (
                  <TableRow key={session.id} className="border-0 align-top [&_td]:py-2.5">
                    <TableCell className="align-top">
                      <div className="font-medium">{session.label}</div>
                      {/* The page a browser paired from, as the server cleaned its Origin. */}
                      <div className="text-muted-foreground text-xs">{session.current ? "this app" : session.audience === "mcp" ? "an agent" : (session.origin ?? "a device")}</div>
                    </TableCell>
                    <TableCell className="whitespace-normal align-top">
                      <div>{short}</div>
                      <div className="text-muted-foreground text-xs">{each}</div>
                    </TableCell>
                    <TableCell className="align-top text-muted-foreground tabular-nums">{session.current ? "now" : `${formatAge(session.lastSeenAt ?? session.createdAt)} ago`}</TableCell>
                    <TableCell className="text-right align-top">{session.current ? null : <RevokeSession environmentId={environmentId} session={session} onRevoked={refresh} />}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </SettingsSection>
    </SettingsPageContainer>
  );
}
