// First, so a pairing link's code is out of the address bar before anything else runs.
import "./pairingLink.ts";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { startTheme } from "./hooks/useTheme.ts";
import { platformKind } from "./platform.ts";
import { AppAtomRegistryProvider } from "./rpc/atomRegistry.ts";
import { router } from "./router.tsx";
import { runtime } from "./runtime.ts";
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
  void runtime.load();
  createRoot(root).render(
    <StrictMode>
      <AppAtomRegistryProvider>
        <RouterProvider router={router} />
      </AppAtomRegistryProvider>
    </StrictMode>,
  );
}
