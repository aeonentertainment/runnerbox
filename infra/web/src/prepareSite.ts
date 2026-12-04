import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HostInputs } from "./hostInputs.ts";
import { headersFile } from "./securityHeaders.ts";

// Files the deploy writes. A bundle carrying its own could name another relay or drop the headers.
const WRITTEN_HERE = new Set(["config.json", "_headers", "_redirects"]);

// Turns a release's `runnerbox-web.tar.gz` into a directory ready for `wrangler deploy`: the bundle
// as built, plus `config.json` naming the relay and `_headers` with the CSP. It checks the archive
// against the `.sha256` file beside it first, and writes into a directory it creates, removing it
// again if anything is refused.
export function prepareSite({ artifact, out, inputs }: { readonly artifact: string; readonly out: string; readonly inputs: HostInputs }) {
  verifySha256(artifact);
  if (existsSync(out)) throw new Error(`${out} already exists. Prepare into a new directory, so nothing from an older deploy is left in it.`);
  const entries = execFileSync("tar", ["-tzf", artifact], { encoding: "utf8" }).split("\n").filter((line) => line !== "");
  const names = entries.map((entry) => entry.replace(/^(\.\/)+/, "").replace(/\/$/, "")).filter((name) => name !== "" && name !== ".");
  const unsafe = names.find((name) => name.startsWith("/") || name.split("/").includes(".."));
  if (unsafe !== undefined) throw new Error(`The archive holds "${unsafe}", outside the bundle.`);
  const ownFile = names.find((name) => WRITTEN_HERE.has(name));
  if (ownFile !== undefined) throw new Error(`The archive holds its own ${ownFile}, which only the deploy writes.`);
  if (!names.includes("index.html")) throw new Error("The archive holds no index.html, so it isn't the web bundle.");

  mkdirSync(out, { recursive: true });
  try {
    execFileSync("tar", ["-xzf", artifact, "-C", out], { stdio: "pipe" });
    refuseLinks(out);
    writeFileSync(join(out, "config.json"), `${JSON.stringify({ relayUrl: inputs.relayUrl })}\n`);
    writeFileSync(join(out, "_headers"), headersFile(inputs));
  } catch (error) {
    rmSync(out, { recursive: true, force: true });
    throw error;
  }
}

function verifySha256(artifact: string) {
  const expected = readFileSync(`${artifact}.sha256`, "utf8").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  const actual = createHash("sha256").update(readFileSync(artifact)).digest("hex");
  if (!/^[0-9a-f]{64}$/.test(expected)) throw new Error(`${artifact}.sha256 holds no sha256.`);
  if (expected !== actual) throw new Error(`${artifact} doesn't match its sha256: expected ${expected}, got ${actual}.`);
}

// A link in the bundle could make Cloudflare serve a file from anywhere on this machine.
function refuseLinks(dir: string) {
  for (const entry of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
    const stat = lstatSync(join(dir, entry));
    if (!stat.isFile() && !stat.isDirectory()) throw new Error(`The archive holds ${entry}, which isn't a plain file.`);
  }
}
