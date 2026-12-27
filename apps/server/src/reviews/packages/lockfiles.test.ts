import assert from "node:assert/strict";
import { test } from "node:test";
import { bunLock } from "./bunLock.ts";
import { cargoLock } from "./cargoLock.ts";
import { npmLock } from "./npmLock.ts";
import { publicRegistryFor } from "./npmrc.ts";
import { pickPackage } from "./pickPackage.ts";
import { pnpmLock } from "./pnpmLock.ts";
import { yarnLock } from "./yarnLock.ts";

const SRI = `sha512-${Buffer.alloc(64, 7).toString("base64")}`;
const PUBLIC = () => true;
const brief = (found: ReadonlyArray<{ name: string; version: string; refused: string | null }>) => found.map(({ name, version, refused }) => `${name}@${version} ${refused ?? "readable"}`);

test("each lockfile format gives a registry package's pinned version and hash", () => {
  const npm = npmLock("package-lock.json", JSON.stringify({ lockfileVersion: 3, packages: { "": {}, "node_modules/expo-router": { version: "58.1.1", resolved: "https://registry.npmjs.org/expo-router/-/expo-router-58.1.1.tgz", integrity: SRI }, "packages/app": { link: true } } }));
  const yarn = yarnLock("yarn.lock", `"expo-router@^58.0.0", expo-router@~58.1.0:\n  version "58.1.1"\n  resolved "https://registry.yarnpkg.com/expo-router/-/expo-router-58.1.1.tgz#abc"\n  integrity ${SRI}\n`);
  const pnpm = pnpmLock("pnpm-lock.yaml", `lockfileVersion: '9.0'\n\npackages:\n\n  expo-router@58.1.1:\n    resolution: {integrity: ${SRI}}\n    engines: {node: '>=18'}\n\nsnapshots:\n\n  expo-router@58.1.1(react@19.0.0):\n    dependencies: {}\n`, PUBLIC);
  const bun = bunLock("bun.lock", `{\n  "lockfileVersion": 1,\n  "packages": {\n    "expo-router": ["expo-router@58.1.1", "", {}, "${SRI}"],\n    "app": ["app@workspace:packages/app"],\n  },\n}\n`, PUBLIC);
  for (const found of [npm, yarn, pnpm, bun]) assert.deepEqual(brief(found), ["expo-router@58.1.1 readable"]);
  const cargo = cargoLock("Cargo.lock", `[[package]]\nname = "serde"\nversion = "1.0.200"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "${"ab".repeat(32)}"\n\n[[package]]\nname = "local"\nversion = "0.1.0"\n`);
  assert.deepEqual(brief(cargo), ["serde@1.0.200 readable"]);
});

test("a package from another registry, with no strong hash, or from yarn 2's cache is refused, saying why", () => {
  const npm = npmLock("package-lock.json", JSON.stringify({ lockfileVersion: 3, packages: {
    "node_modules/@corp/secret": { version: "1.0.0", resolved: "https://npm.corp.example/@corp/secret/-/secret-1.0.0.tgz", integrity: SRI },
    "node_modules/old": { version: "1.0.0", resolved: "https://registry.npmjs.org/old/-/old-1.0.0.tgz", integrity: "sha1-abc=" },
  } }));
  assert.deepEqual(brief(npm), ["@corp/secret@1.0.0 the lockfile says it doesn't come from the public npm registry", "old@1.0.0 the lockfile has no SHA-256 or stronger hash to check it by"]);
  const berry = yarnLock("yarn.lock", `__metadata:\n  version: 8\n\n"expo-router@npm:^58.0.0":\n  version: 58.1.1\n  resolution: "expo-router@npm:58.1.1"\n  checksum: 10c0/abc\n`);
  assert.match(berry[0]?.refused ?? "", /Yarn's own cache/);
  const cargo = cargoLock("Cargo.lock", `[[package]]\nname = "forked"\nversion = "1.0.0"\nsource = "git+https://github.com/example/forked#abc"\n`);
  assert.match(cargo[0]?.refused ?? "", /doesn't come from crates.io/);
});

test("pnpm and bun record no address, so the repository's .npmrc decides, scope by scope", () => {
  const publicFor = publicRegistryFor(["registry=https://registry.npmjs.org/\n@corp:registry=https://npm.corp.example\n"]);
  const pnpm = pnpmLock("pnpm-lock.yaml", `packages:\n\n  '@corp/secret@2.0.0':\n    resolution: {integrity: ${SRI}}\n\n  '@expo/vector-icons@15.0.0':\n    resolution: {integrity: ${SRI}}\n`, publicFor);
  assert.deepEqual(brief(pnpm), ["@corp/secret@2.0.0 the repository's registry settings send it somewhere other than the public npm registry", "@expo/vector-icons@15.0.0 readable"]);
  assert.equal(publicRegistryFor(["registry=https://npm.corp.example/"])("left-pad"), false);
  assert.equal(publicRegistryFor([])("left-pad"), true);
});

test("the reviewer chooses only among the versions a lockfile pins", () => {
  const lockfiles = { read: ["package-lock.json"], unread: [], packages: npmLock("package-lock.json", JSON.stringify({ lockfileVersion: 3, packages: {
    "node_modules/react": { version: "19.0.0", resolved: "https://registry.npmjs.org/react/-/react-19.0.0.tgz", integrity: SRI },
    "node_modules/old/node_modules/react": { version: "18.3.1", resolved: "https://registry.npmjs.org/react/-/react-18.3.1.tgz", integrity: SRI },
  } })) };
  const why = (picked: ReturnType<typeof pickPackage>) => (picked.ok ? `${picked.locked.name}@${picked.locked.version}` : picked.why);
  assert.equal(why(pickPackage(lockfiles, { name: "react" })), "react is pinned at 2 versions: 19.0.0, 18.3.1. Name one with version.");
  assert.equal(why(pickPackage(lockfiles, { name: "react", version: "18.3.1" })), "react@18.3.1");
  assert.equal(why(pickPackage(lockfiles, { name: "react", version: "17.0.2" })), "react is pinned at 19.0.0, 18.3.1, not 17.0.2.");
  assert.match(why(pickPackage(lockfiles, { name: "lodash" })), /^lodash isn't pinned by a lockfile here/);
});
