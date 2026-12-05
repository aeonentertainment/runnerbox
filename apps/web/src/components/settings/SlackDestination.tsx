import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { answerOf } from "../../lib/answer.ts";
import { appAtomRegistry } from "../../rpc/atomRegistry.ts";
import { runtime } from "../../runtime.ts";
import { alertDestinationsAtom, connectStatusAtom } from "../../state/connect.ts";
import { Button } from "../ui/button.tsx";
import { SettingsRow } from "./settingsLayout.tsx";

// Alerts in Slack, through the Runnerbox Connect account this app is signed in to. The relay keeps
// the channel; the app only starts the install and shows which channel. Without Connect, as on a
// hosted site with no relay, it says what Slack needs instead.
export function SlackDestination() {
  const connect = runtime.connect;
  const status = answerOf(useAtomValue(connectStatusAtom));
  const destinations = answerOf(useAtomValue(alertDestinationsAtom));
  const [error, setError] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const refresh = () => appAtomRegistry.refresh(alertDestinationsAtom);
  const act = (work: Promise<void>, after: () => void) => {
    setError(null);
    work.then(after, (cause: unknown) => setError(cause instanceof Error ? cause.message : "That didn't work."));
  };
  const slack = destinations.data?.slack ?? null;
  // The hosted app reads and disconnects a channel but can't start an install: the relay refuses
  // one from a browser sign-in.
  const connectSlack = connect?.connectSlack;
  const disconnectSlack = connect?.disconnectSlack;
  const signedIn = connect !== undefined && status.data?.signedIn === true;
  const description =
    connect === undefined
      ? "Slack alerts need this server linked to Runnerbox Connect, with runnerbox link, and a channel connected from the desktop app."
      : !signedIn
        ? "Sign in to Runnerbox Connect under Settings, Environments, and link this server, to send its alerts to Slack."
        : slack
          ? `Alerts from servers linked to your account go to ${slack.channel} in ${slack.team}.`
          : !connectSlack
            ? "Alerts go to Slack through your Runnerbox Connect account. Connect a channel from the desktop app."
            : waiting
              ? "Finish in the browser, then check again."
              : "Pick a channel in Slack. Alerts from servers linked to your account go there.";
  return (
    <SettingsRow
      title="Slack"
      description={error ?? description}
      control={
        !signedIn ? null : slack ? (
          disconnectSlack ? (
            <Button size="sm" variant="outline" onClick={() => act(disconnectSlack(), refresh)}>
              Disconnect
            </Button>
          ) : null
        ) : !connectSlack ? null : waiting ? (
          <Button size="sm" variant="outline" onClick={refresh}>
            Check again
          </Button>
        ) : (
          <Button size="sm" onClick={() => act(connectSlack(), () => setWaiting(true))}>
            Connect Slack
          </Button>
        )
      }
    />
  );
}
