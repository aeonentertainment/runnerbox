import { platform, platformKind } from "./platform.ts";
import { endHostedSession } from "./platform/endHostedSession.ts";
import { runtime } from "./runtime.ts";
import { clearEnvironmentData } from "./state/clearEnvironmentData.ts";

// Signing out of Runnerbox Connect. The desktop app keeps its machines, reached other ways too;
// the hosted app forgets the ones it reached through Connect and keeps the ones it paired.
export const signOut = () => (platformKind === "hosted" ? endHostedSession({ runtime, platform, clearStores: clearEnvironmentData }) : (runtime.connect?.signOut() ?? Promise.resolve()));
