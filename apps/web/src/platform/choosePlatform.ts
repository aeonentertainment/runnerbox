import type { ClientPlatform } from "@runnerbox/client-runtime";
import * as Option from "effect/Option";
import { browserPlatform } from "./browser.ts";
import { createHostedPlatform } from "./hosted.ts";
import { decodeHostedConfig } from "./hostedConfig.ts";
import { hostedSession } from "./hostedSession.ts";
import { memoryCatalog } from "./memoryCatalog.ts";

export type PlatformChoice = { readonly kind: "desktop" | "hosted" | "dev" | "refused"; readonly platform: ClientPlatform };

// The desktop bridge when there is one. Otherwise `config.json` beside the bundle decides: a relay
// named there makes this the hosted app, and no such file means the Vite dev server. Anything
// else is refused, with a platform that reaches nothing, rather than falling back to one that
// keeps tokens in this origin's storage.
export async function choosePlatform(bridge: ClientPlatform | undefined, fetchConfig: () => Promise<Response>): Promise<PlatformChoice> {
  if (bridge) return { kind: "desktop", platform: bridge };
  const refused = { kind: "refused", platform: { catalog: memoryCatalog() } } as const;
  const response = await fetchConfig().catch(() => null);
  if (response?.status === 404) return { kind: "dev", platform: browserPlatform };
  if (!response?.ok) return refused;
  const config = decodeHostedConfig(await response.json().catch(() => null));
  return Option.match(config, {
    onNone: () => refused,
    onSome: ({ relayUrl }) => ({ kind: "hosted", platform: createHostedPlatform({ relayUrl, session: hostedSession }) }),
  });
}
