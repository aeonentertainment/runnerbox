// Bundles main and the preload to CommonJS. The preload runs sandboxed, where only `electron`
// can be required, so everything else it uses is bundled in.
//   RUNNERBOX_RELAY_URL=https://relay.example.com node scripts/build.ts
// RUNNERBOX_RELAY_URL, optional, is the relay the app signs in to with one press. It must be a
// plain https origin; anything else is left out, with a warning, as if it weren't set.
import { build, type BuildOptions } from "esbuild";
import { relayOrigin } from "../../../packages/client-runtime/src/relayOrigin.ts";

// Blank counts as unset, as an unset secret reads in a workflow.
const named = (process.env.RUNNERBOX_RELAY_URL ?? "").trim();
const relay = named === "" ? null : relayOrigin(named);
// The value isn't printed, and the release reads it from a secret, which Actions masks: the log is
// public, and keeping a real host name out of it is the builder's choice, though the app carries it.
if (named !== "" && relay === null) {
  console.error("::warning::RUNNERBOX_RELAY_URL isn't a plain https origin (https://host or https://host:port, nothing after), so this build names no relay.");
}
if (relay !== null) console.log("This build signs in to the relay RUNNERBOX_RELAY_URL names.");

const shared: BuildOptions = { bundle: true, platform: "node", format: "cjs", target: "node22", external: ["electron"], logLevel: "info" };
await build({ ...shared, entryPoints: ["src/main.ts"], outfile: "dist/main.cjs" });
await build({ ...shared, entryPoints: ["src/preload.ts"], outfile: "dist/preload.cjs", define: { RUNNERBOX_DEFAULT_RELAY: JSON.stringify(relay) } });
