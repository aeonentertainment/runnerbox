import { useAtomValue } from "@effect/atom-react";
import { RPC_METHODS } from "@runnerbox/contracts";
import { answerOf, setUpFrom, signInRead, UNKNOWN_AFTER_MS } from "../lib/setUp.ts";
import { connectionStatusAtom, sessionScopesAtom } from "../state/connections.ts";
import { githubAtom } from "../state/github.ts";
import { useActiveEnvironment } from "./useEnvironment.ts";
import { useServerCapabilityState } from "./useServerCapabilities.ts";
import { useWaitOver } from "./useWaitOver.ts";

// Whether the active machine's server is signed in to GitHub, which reruns and logs go through:
// false only when its status says no one is, null while that may still come. Anything unknown, as
// a server older than the sign-in, a session that may not ask, or a status that fails or doesn't
// come, counts as signed in, so nothing it might still do is taken away.
export function useSignedInToGitHub() {
  const environmentId = useActiveEnvironment().environment?.environmentId ?? "";
  const { capabilities, known } = useServerCapabilityState();
  const answer = answerOf(useAtomValue(connectionStatusAtom(environmentId)), useAtomValue(sessionScopesAtom(environmentId)), RPC_METHODS.githubStatus, useAtomValue(githubAtom(environmentId)));
  const waitedOut = useWaitOver(UNKNOWN_AFTER_MS, environmentId);
  // A server older than the sign-in has no answer to give.
  const signedIn = setUpFrom(known && !capabilities.github ? { ...answer, may: false } : answer, signInRead, waitedOut);
  return signedIn === null ? null : signedIn !== "no";
}
