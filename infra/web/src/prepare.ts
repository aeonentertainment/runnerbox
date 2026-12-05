// Prepares the hosted web app for `wrangler deploy`. Run from infra/web in a checkout at the
// release's tag, beside the release's runnerbox-web.tar.gz, .sha256 and .sig (docs/web-setup.md):
//   node src/prepare.ts --artifact runnerbox-web.tar.gz --version <version> [--relay https://relay.example.com] --out site
// Without --relay the app only pairs by address, with no Connect sign-in.
// The signature is checked against this checkout's release-keys.json. A build of your own has
// none: --unsigned-local-build skips the check, and says so.
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readReleaseKeys } from "../../../scripts/release-keys.ts";
import { readHostInputs } from "./hostInputs.ts";
import { prepareSite, type Provenance } from "./prepareSite.ts";

// Flags older releases of this script took. Refused by name, so a deploy script written for them
// stops instead of going out with a policy its author didn't expect.
const DROPPED = ["--clerk-frontend-api", "--tunnel-domain"];
const dropped = DROPPED.filter((flag) => process.argv.some((arg) => arg === flag || arg.startsWith(`${flag}=`)));
if (dropped.length > 0) {
  console.error(`${dropped.join(" and ")} no longer exist: the page may connect to any HTTPS host, which covers the Clerk Frontend API and the tunnel hostnames. Leave them out; see docs/web-setup.md.`);
  process.exit(1);
}

const { values } = parseArgs({
  options: {
    artifact: { type: "string" },
    version: { type: "string" },
    relay: { type: "string" },
    out: { type: "string", default: "site" },
    "unsigned-local-build": { type: "boolean", default: false },
  },
});
const { artifact, version, relay, out, "unsigned-local-build": unsigned } = values;
if (artifact === undefined || (version === undefined) === !unsigned) {
  console.error("Needs --artifact, and either --version or --unsigned-local-build; see docs/web-setup.md.");
  process.exit(1);
}
try {
  const provenance: Provenance = version === undefined ? "unsigned-local-build" : { version, keys: readReleaseKeys(fileURLToPath(new URL("../../../release-keys.json", import.meta.url))) };
  if (provenance === "unsigned-local-build") console.warn("UNSIGNED LOCAL BUILD: no signature is checked, so nothing says who built this bundle.");
  prepareSite({ artifact, out, inputs: readHostInputs({ relayUrl: relay }), provenance });
  console.log(`${out} is ready to deploy.`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
