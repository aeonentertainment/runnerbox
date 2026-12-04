// Prepares the hosted web app for `wrangler deploy`. Run from infra/web in a checkout at the
// release's tag, beside the release's runnerbox-web.tar.gz, .sha256 and .sig (docs/web-setup.md):
//   node src/prepare.ts --artifact runnerbox-web.tar.gz --version <version> \
//     --relay https://relay.example.com --clerk-frontend-api clerk.example.com --tunnel-domain example.net --out site
// The signature is checked against this checkout's release-keys.json. A build of your own has
// none: --unsigned-local-build skips the check, and says so.
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readReleaseKeys } from "../../../scripts/release-keys.ts";
import { readHostInputs } from "./hostInputs.ts";
import { prepareSite, type Provenance } from "./prepareSite.ts";

const { values } = parseArgs({
  options: {
    artifact: { type: "string" },
    version: { type: "string" },
    relay: { type: "string" },
    "clerk-frontend-api": { type: "string" },
    "tunnel-domain": { type: "string" },
    out: { type: "string", default: "site" },
    "unsigned-local-build": { type: "boolean", default: false },
  },
});
const { artifact, version, relay, "clerk-frontend-api": clerkFrontendApi, "tunnel-domain": tunnelDomain, out, "unsigned-local-build": unsigned } = values;
if (artifact === undefined || relay === undefined || clerkFrontendApi === undefined || tunnelDomain === undefined || (version === undefined) === !unsigned) {
  console.error("Needs --artifact, --relay, --clerk-frontend-api, --tunnel-domain, and either --version or --unsigned-local-build; see docs/web-setup.md.");
  process.exit(1);
}
try {
  const provenance: Provenance = version === undefined ? "unsigned-local-build" : { version, keys: readReleaseKeys(fileURLToPath(new URL("../../../release-keys.json", import.meta.url))) };
  if (provenance === "unsigned-local-build") console.warn("UNSIGNED LOCAL BUILD: no signature is checked, so nothing says who built this bundle.");
  prepareSite({ artifact, out, inputs: readHostInputs({ relayUrl: relay, clerkFrontendApi, tunnelDomain }), provenance });
  console.log(`${out} is ready to deploy.`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
