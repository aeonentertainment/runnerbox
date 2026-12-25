// Bundles the CLI and server into dist/runnerbox.js, with the repository its releases come from
// built in when RUNNERBOX_UPDATE_REPO names one (owner/name), as the desktop build takes it:
//   RUNNERBOX_UPDATE_REPO=owner/name node scripts/build.ts [outfile]
// Without it, as from a checkout, the server knows no repository and can't update itself. The
// public keys in release-keys.json are written in too: with any, the server installs only releases
// signed by one of them.
import { build } from "esbuild";
import rootPackage from "../package.json" with { type: "json" };
import { readReleaseKeys } from "./release-keys.ts";

const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const repository = process.env.RUNNERBOX_UPDATE_REPO ?? "";
if (repository !== "" && !REPOSITORY.test(repository)) {
  console.error(`RUNNERBOX_UPDATE_REPO is "${repository}", not owner/name.`);
  process.exit(1);
}

// On an older Node the bundle says what it needs before any of its code runs, in syntax old Node
// parses. A Node older than 20.19 that reads it as CommonJS, outside a "type": "module" package,
// fails to parse it first, which nothing inside the file can catch.
const engine = /^>=(\d+)\.(\d+)$/.exec(rootPackage.engines.node);
if (!engine) throw new Error(`package.json's engines.node is "${rootPackage.engines.node}", not >=major.minor.`);
const [, major, minor] = engine;
const nodeCheck = `{ const [major, minor] = process.versions.node.split(".").map(Number); if (major < ${major} || (major === ${major} && minor < ${minor})) { console.error("runnerbox needs Node ${major}.${minor} or newer; this is " + process.versions.node + "."); process.exit(1); } }`;

await build({
  entryPoints: ["src/main.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outfile: process.argv[2] ?? "dist/runnerbox.js",
  // Bundled CommonJS calls `require`, which an ES module lacks. The import gets its own name, since
  // bundled code such as @effect/platform-node imports `createRequire` at the top level too.
  banner: { js: nodeCheck + " import { createRequire as runnerboxCreateRequire } from 'node:module'; const require = runnerboxCreateRequire(import.meta.url);" },
  define: {
    RUNNERBOX_RELEASE_KEYS: JSON.stringify(readReleaseKeys()),
    ...(repository === "" ? {} : { RUNNERBOX_RELEASE_REPO: JSON.stringify(repository) }),
  },
});
