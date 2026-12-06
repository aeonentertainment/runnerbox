import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type ReleaseKey, verifyRelease } from "../../../apps/server/src/update/supervisor/signature.ts";
import { checkedSha256 } from "../../../scripts/release-checksum.ts";
import type { HostInputs } from "./hostInputs.ts";
import { withPagePolicy } from "./pagePolicy.ts";
import { readArchive } from "./readArchive.ts";
import { headersFile, metaContentSecurityPolicy } from "./securityHeaders.ts";
import { siteEntries } from "./siteEntries.ts";

// Whose archive this is: a release, checked against the keys in release-keys.json at its tag, or
// a build of your own, which nothing vouches for.
export type Provenance = { readonly version: string; readonly keys: ReadonlyArray<ReleaseKey> } | "unsigned-local-build";

// Turns a release's `runnerbox-web.tar.gz` into a directory ready for `wrangler deploy`: the bundle
// as built, plus `config.json` naming the relay, if any, and `_headers` with the CSP. With a relay,
// index.html's own policy becomes the header's, so Clerk's sign-in isn't blocked by it. Before unpacking it
// checks the archive's sha256 and the release's signature over it, and reads every entry, refusing
// anything but plain files the bundle should hold. It writes into a directory it creates, and
// removes it again if anything fails.
export function prepareSite({ artifact, out, inputs, provenance }: { readonly artifact: string; readonly out: string; readonly inputs: HostInputs; readonly provenance: Provenance }) {
  const sha256 = checkedSha256(artifact);
  if (provenance !== "unsigned-local-build") {
    const { version, keys } = provenance;
    if (keys.length === 0) throw new Error("release-keys.json has no keys, so no release is signed. Prepare a build of your own with --unsigned-local-build.");
    if (!existsSync(`${artifact}.sig`)) throw new Error(`${artifact}.sig is missing. Download it with the archive.`);
    if (!verifyRelease(keys, version, sha256, readFileSync(`${artifact}.sig`, "utf8"), "runnerbox-web.tar.gz")) {
      throw new Error(`${artifact} isn't signed for ${version} by a key in release-keys.json. Check the version, and that the checkout is at its tag.`);
    }
  }
  const entries = siteEntries(readArchive(readFileSync(artifact)));
  if (existsSync(out)) throw new Error(`${out} already exists. Prepare into a new directory, so nothing from an older deploy is left in it.`);

  // The first directory this made, `out` or a parent of it, so a failure leaves none behind.
  const created = mkdirSync(out, { recursive: true }) ?? out;
  try {
    for (const entry of entries) {
      const path = join(out, entry.name);
      if (entry.kind === "directory") mkdirSync(path, { recursive: true });
      else {
        mkdirSync(dirname(path), { recursive: true });
        const data = entry.name === "index.html" && inputs.relayUrl !== undefined ? withPagePolicy(entry.data.toString("utf8"), metaContentSecurityPolicy(inputs)) : entry.data;
        writeFileSync(path, data, { flag: "wx", mode: 0o644 });
      }
    }
    writeFileSync(join(out, "config.json"), `${JSON.stringify(inputs.relayUrl === undefined ? {} : { relayUrl: inputs.relayUrl })}\n`, { flag: "wx" });
    writeFileSync(join(out, "_headers"), headersFile(inputs), { flag: "wx" });
  } catch (error) {
    rmSync(created, { recursive: true, force: true });
    throw error;
  }
}
