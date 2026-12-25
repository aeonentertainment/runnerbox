import type { ClientPlatform } from "@runnerbox/client-runtime";
import * as Option from "effect/Option";
import { browserPlatform } from "./browser.ts";
import { createHostedPlatform } from "./hosted.ts";
import { decodeHostedConfig } from "./hostedConfig.ts";
import { hostedSession } from "./hostedSession.ts";
import { memoryCatalog } from "./memoryCatalog.ts";

// `relayUrl` is the relay a hosted deploy's `config.json` names, which the page signs in to.
// `servedFrom` is the page's own origin when its own runnerbox server served it.
export type PlatformChoice = { readonly kind: "desktop" | "hosted" | "dev" | "refused"; readonly platform: ClientPlatform; readonly relayUrl?: string; readonly servedFrom?: string };

// The desktop bridge when there is one. Otherwise `config.json` beside the bundle decides: a valid
// one makes this the hosted app, with Connect when it names a relay, and no such file on the Vite
// dev server means today's dev platform. Anything else, a built bundle missing the file included, is refused with a platform
// that reaches nothing, rather than falling back to one that keeps tokens in this origin's storage.
export async function choosePlatform(bridge: ClientPlatform | undefined, fetchConfig: () => Promise<Response>, devServer: boolean, pageOrigin = ""): Promise<PlatformChoice> {
  if (bridge) return { kind: "desktop", platform: bridge };
  const refused = { kind: "refused", platform: { catalog: memoryCatalog() } } as const;
  const response = await fetchConfig().catch(() => null);
  if (response?.status === 404 && devServer) return { kind: "dev", platform: browserPlatform };
  if (!response?.ok) return refused;
  const config = decodeHostedConfig(await response.json().catch(() => null));
  return Option.match(config, {
    onNone: () => refused,
    onSome: (found) => {
      const relayUrl = "relayUrl" in found ? found.relayUrl : undefined;
      return {
        kind: "hosted",
        platform: createHostedPlatform({ relayUrl, session: hostedSession, indexedDb: globalThis.indexedDB, openTabs: () => new BroadcastChannel("runnerbox-pairings") }),
        ...(relayUrl === undefined ? {} : { relayUrl }),
        ...("self" in found ? { servedFrom: pageOrigin } : {}),
      };
    },
  });
}
