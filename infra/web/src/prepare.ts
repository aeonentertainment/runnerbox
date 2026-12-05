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

const USAGE = "Usage: node src/prepare.ts --artifact runnerbox-web.tar.gz (--version <version> | --unsigned-local-build) [--relay <url>] [--out site]; see docs/web-setup.md.";

function refuse(message: string): never {
  console.error(message);
  process.exit(1);
}

// Flags older releases of this script took. Refused by name, so a deploy script written for them
// stops instead of going out with a policy its author didn't expect.
const DROPPED = ["--clerk-frontend-api", "--tunnel-domain"];
const dropped = DROPPED.filter((flag) => process.argv.some((arg) => arg === flag || arg.startsWith(`${flag}=`)));
if (dropped.length > 0) {
  refuse(`${dropped.join(" and ")} ${dropped.length === 1 ? "no longer exists" : "no longer exist"}: the page may connect to any HTTPS host, which covers the Clerk Frontend API and the tunnel hostnames. Leave ${dropped.length === 1 ? "it" : "them"} out; see docs/web-setup.md.`);
}

const parsed = (() => {
  try {
    return parseArgs({
      options: {
        artifact: { type: "string" },
        version: { type: "string" },
        relay: { type: "string" },
        out: { type: "string", default: "site" },
        "unsigned-local-build": { type: "boolean", default: false },
      },
    });
  } catch (error) {
    // Node's own message names the flag, as in "Unknown option '--relay-url'".
    return refuse(`${error instanceof Error ? error.message : error}\n${USAGE}`);
  }
})();
const { artifact, version, relay, out, "unsigned-local-build": unsigned } = parsed.values;
if (artifact === undefined || (version === undefined) === !unsigned) refuse(`Needs --artifact, and either --version or --unsigned-local-build.\n${USAGE}`);
try {
  const provenance: Provenance = version === undefined ? "unsigned-local-build" : { version, keys: readReleaseKeys(fileURLToPath(new URL("../../../release-keys.json", import.meta.url))) };
  if (provenance === "unsigned-local-build") console.warn("UNSIGNED LOCAL BUILD: no signature is checked, so nothing says who built this bundle.");
  prepareSite({ artifact, out, inputs: readHostInputs({ relayUrl: relay }), provenance });
  // Said every time, so a deploy script that dropped --relay doesn't lose Connect without a word.
  if (relay === undefined) console.log("No relay named: this site pairs by address only, with no Runnerbox Connect. Add --relay <url> for Connect.");
  console.log(`${out} is ready to deploy.`);
} catch (error) {
  refuse(error instanceof Error ? error.message : String(error));
}
