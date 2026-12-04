// Prepares the hosted web app for `wrangler deploy`. Run from infra/web, beside the release's
// runnerbox-web.tar.gz and runnerbox-web.tar.gz.sha256 (docs/web-setup.md):
//   node src/prepare.ts --artifact runnerbox-web.tar.gz --relay https://relay.example.com \
//     --clerk-frontend-api clerk.example.com --tunnel-domain example.net --out site
import { parseArgs } from "node:util";
import { readHostInputs } from "./hostInputs.ts";
import { prepareSite } from "./prepareSite.ts";

const { values } = parseArgs({
  options: {
    artifact: { type: "string" },
    relay: { type: "string" },
    "clerk-frontend-api": { type: "string" },
    "tunnel-domain": { type: "string" },
    out: { type: "string", default: "site" },
  },
});
const { artifact, relay, "clerk-frontend-api": clerkFrontendApi, "tunnel-domain": tunnelDomain, out } = values;
if (artifact === undefined || relay === undefined || clerkFrontendApi === undefined || tunnelDomain === undefined) {
  console.error("Needs --artifact, --relay, --clerk-frontend-api and --tunnel-domain; see docs/web-setup.md.");
  process.exit(1);
}
try {
  prepareSite({ artifact, out, inputs: readHostInputs({ relayUrl: relay, clerkFrontendApi, tunnelDomain }) });
  console.log(`${out} is ready to deploy.`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
