import { type ClientPlatform, relayOrigin } from "@runnerbox/client-runtime";

// What pressing a sign-in control does: open the field to name a relay, or sign in at once.
export type RelayPress = { readonly kind: "open-field" } | { readonly kind: "sign-in"; readonly run: () => Promise<void> };
const OPEN_FIELD: RelayPress = { kind: "open-field" };

// Each sign-in opens the browser and listens on loopback until it's finished, so a press while one
// is under way joins it rather than starting a second.
function oneAtATime(signIn: (relayUrl: string) => Promise<void>) {
  let running: Promise<void> | null = null;
  return (relayUrl: string) => {
    running ??= signIn(relayUrl).finally(() => {
      running = null;
    });
    return running;
  };
}

// Connect's Sign in where the platform can start one (the desktop app). A relay the build named is
// signed in to with one press, and "Use another relay" opens the field. Without one, or with one
// that isn't a plain https origin, Sign in opens the field. Null where the platform can't sign in.
export function relaySignIn(connect: ClientPlatform["connect"]) {
  if (!connect?.signIn) return null;
  const signInAt = oneAtATime(connect.signIn);
  const relay = connect.defaultRelayUrl === undefined ? null : relayOrigin(connect.defaultRelayUrl);
  if (relay === null) return { relay, signInAt, signIn: OPEN_FIELD, useAnother: null };
  const signInThere: RelayPress = { kind: "sign-in", run: () => signInAt(relay) };
  return { relay, signInAt, signIn: signInThere, useAnother: OPEN_FIELD };
}
