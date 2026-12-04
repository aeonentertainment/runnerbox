// Signs a release's files, and checks a release is signed when it has to be:
//   RUNNERBOX_RELEASE_SIGNING_KEY=<PEM> node scripts/release-signature.ts sign <version> <dir>
//   node scripts/release-signature.ts verify <version> <dir>
// <dir> holds runnerbox.js and runnerbox.js.sha256, and runnerbox-web.tar.gz and its .sha256 when
// the release carries the web client. Each is signed into <file>.sig. `sign` fails unless each
// signature verifies against a key in release-keys.json, so a secret and a committed key that
// don't match stop the release. `verify` passes with no keys in the list, since nothing is asked
// to be signed yet; with any, it fails unless every file there has a .sig that verifies.
import { createPrivateKey, sign } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { releaseMessage, type SignedFile, verifyRelease } from "../apps/server/src/update/supervisor/signature.ts";
import { checkedSha256 } from "./release-checksum.ts";
import { readReleaseKeys } from "./release-keys.ts";

const [command, version = "", dir = ""] = process.argv.slice(2);
const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

if ((command !== "sign" && command !== "verify") || !version || !dir) fail("Usage: release-signature.ts sign|verify <version> <dir>");
const keys = readReleaseKeys();
// runnerbox.js is in every release; the web archive only in those that build it.
const files = (["runnerbox.js", "runnerbox-web.tar.gz"] as const satisfies ReadonlyArray<SignedFile>).filter((file) => file === "runnerbox.js" || existsSync(join(dir, file)));

for (const file of files) {
  let sha256 = "";
  try {
    sha256 = checkedSha256(join(dir, file));
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  const signaturePath = join(dir, `${file}.sig`);
  if (command === "sign") {
    const pem = process.env.RUNNERBOX_RELEASE_SIGNING_KEY ?? "";
    if (pem === "") fail("RUNNERBOX_RELEASE_SIGNING_KEY is empty.");
    const signature = sign(null, Buffer.from(releaseMessage(version, sha256, file)), createPrivateKey(pem)).toString("base64");
    if (!verifyRelease(keys, version, sha256, signature, file)) fail("The signature doesn't verify against any key in release-keys.json: the release environment's key and the committed public key don't match.");
    writeFileSync(signaturePath, `${signature}\n`);
    console.log(`Signed ${file} ${version}.`);
  } else if (keys.length === 0) {
    console.log(`release-keys.json has no keys, so ${file} doesn't need a signature.`);
  } else {
    if (!existsSync(signaturePath)) fail(`release-keys.json has a key, but ${file} ${version} has no signature. Whoever checks would refuse it.`);
    if (!verifyRelease(keys, version, sha256, readFileSync(signaturePath, "utf8"), file)) fail(`${file}.sig doesn't verify against release-keys.json for ${version}. Whoever checks would refuse it.`);
    console.log(`${file} ${version} is signed by a key in release-keys.json.`);
  }
}
