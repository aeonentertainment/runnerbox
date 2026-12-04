import { platform, platformKind } from "./platform.ts";
import { endHostedSession } from "./platform/endHostedSession.ts";
import { runtime } from "./runtime.ts";
import { clearEnvironmentData } from "./state/clearEnvironmentData.ts";

// Signing out of Runnerbox Connect. The desktop app keeps its machines, reached other ways too;
// the hosted app's machines came only from this sign-in, so they all go with it.
export const signOut = () => (platformKind === "hosted" ? endHostedSession({ runtime, platform, clearStores: clearEnvironmentData }) : (runtime.connect?.signOut() ?? Promise.resolve()));
