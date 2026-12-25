// First, so a pairing link's code is out of the address bar before anything else runs.
import "./pairingLink.ts";
import { relayClient } from "@runnerbox/connect/relay";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { startTheme } from "./hooks/useTheme.ts";
import { platformChoice, platformKind } from "./platform.ts";
import { startHostedSignIn } from "./platform/hostedSignIn.ts";
import { AppAtomRegistryProvider, appAtomRegistry } from "./rpc/atomRegistry.ts";
import { router } from "./router.tsx";
import { runtime } from "./runtime.ts";
import { signOut } from "./signOut.ts";
import { connectStatusAtom } from "./state/connect.ts";
import { pairWithItself } from "./state/servedPairing.ts";
// The bundled Inter, as T3 Code loads it: after the system font in its stack.
import "@fontsource-variable/inter";
import "./styles.css";

startTheme();
const root = document.getElementById("root")!;

// A config.json that's missing, unreachable or not as expected stops the app here, so a broken
// deploy says why instead of showing an app that reaches nothing.
if (platformKind === "refused") {
  root.textContent = "runnerbox can't start: this site's config.json is missing, unreachable or not valid.";
} else {
  void runtime
    .load()
    .then(pairWithItself)
    .then((to) => to !== null && router.history.replace(to));
  // Only a hosted deploy whose config.json names a relay loads Clerk, and only from here.
  const signInChanged = () => appAtomRegistry.refresh(connectStatusAtom);
  void startHostedSignIn(platformChoice, {
    readConfig: (relayUrl) => relayClient(relayUrl).config(),
    loadClerk: (publishableKey) =>
      import("./platform/loadClerk.ts").then(({ loadClerk }) => loadClerk(publishableKey, { push: (to) => router.history.push(to), replace: (to) => router.history.replace(to) })),
    onSignedIn: signInChanged,
    onLost: () => void signOut().then(signInChanged, signInChanged),
  });
  createRoot(root).render(
    <StrictMode>
      <AppAtomRegistryProvider>
        <RouterProvider router={router} />
      </AppAtomRegistryProvider>
    </StrictMode>,
  );
}
