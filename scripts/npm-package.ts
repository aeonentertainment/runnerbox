// Writes the npm package of a built `runnerbox.js` into a directory, ready for `npm publish`:
//   node scripts/npm-package.ts [bundle] [outdir]
// The defaults are dist/runnerbox.js and dist/npm. The version and repository are the bundle's
// own, read from `--version`, so the package says what the file it carries prints. Besides the
// bundle it holds a short README and the license notices, which MIT asks every copy to keep.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import rootPackage from "../package.json" with { type: "json" };

const bundle = process.argv[2] ?? "dist/runnerbox.js";
const out = process.argv[3] ?? "dist/npm";

// "1.2.3", or "1.2.3 (releases from owner/name)" for a release build.
const printed = execFileSync(process.execPath, [bundle, "--version"], { encoding: "utf8" }).trim();
const match = /^(\S+)(?: \(releases from ([\w.-]+\/[\w.-]+)\))?$/.exec(printed);
if (!match) throw new Error(`${bundle} --version printed "${printed}", not a version.`);
const [, version, repository] = match;

const readme = `# runnerbox

See what's slow and flaky in your GitHub Actions.

\`\`\`bash
npx runnerbox report --repo owner/name
\`\`\`

It reads the repository's Actions history with \`GITHUB_TOKEN\`, or your \`gh\` login if that isn't set, and says which job uses the most runner time, which failures passed on a retry, and how long jobs wait for a runner. It only reads, and sends nothing anywhere but GitHub. It needs Node ${rootPackage.engines.node.replace(/^>=/, "")} or newer.
${repository ? `\nRunning jobs on your own hardware, the app and everything else: https://github.com/${repository}\n` : ""}`;

const manifest = {
  name: "runnerbox",
  version,
  description: rootPackage.description,
  license: rootPackage.license,
  type: "module",
  bin: { runnerbox: "runnerbox.js" },
  files: ["runnerbox.js", "THIRD_PARTY_NOTICES.md"],
  engines: rootPackage.engines,
  ...(repository ? { repository: { type: "git", url: `git+https://github.com/${repository}.git` }, homepage: `https://github.com/${repository}` } : {}),
};

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
copyFileSync(bundle, join(out, "runnerbox.js"));
copyFileSync("LICENSE", join(out, "LICENSE"));
copyFileSync("THIRD_PARTY_NOTICES.md", join(out, "THIRD_PARTY_NOTICES.md"));
writeFileSync(join(out, "README.md"), readme);
writeFileSync(join(out, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Wrote the npm package for runnerbox ${version} to ${out}.`);
