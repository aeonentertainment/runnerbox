import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { releaseMessage } from "../../apps/server/src/update/supervisor/signature.ts";
import { releaseDir, switchServeToRelease } from "./serve-release.ts";

const dir = await mkdtemp(join(tmpdir(), "runnerbox-serve-release-"));
after(() => rm(dir, { recursive: true }));

const VERSION = "0.2.0-nightly.20261130.44";
const bundle = "console.log('runnerbox');\n";
const sha256 = createHash("sha256").update(bundle).digest("hex");
const trusted = generateKeyPairSync("ed25519");
const stranger = generateKeyPairSync("ed25519");
const signedBy = (key: typeof trusted) => sign(null, Buffer.from(releaseMessage(VERSION, sha256)), key.privateKey).toString("base64");

// A release host whose runnerbox.js is signed by `signer`.
async function releases(signer: typeof trusted) {
  const files: Record<string, string> = { "runnerbox.js": bundle, "runnerbox.js.sha256": `${sha256}  runnerbox.js\n`, "runnerbox.js.sig": `${signedBy(signer)}\n` };
  const server = createServer((request, response) => {
    const name = request.url?.split("/").at(-1) ?? "";
    const body = request.url?.startsWith(`/v${VERSION}/`) ? files[name] : undefined;
    if (body === undefined) return void response.writeHead(404).end();
    response.writeHead(200, { "content-length": Buffer.byteLength(body) }).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  return { source: () => ({ releaseUrl: (version: string) => `${base}/v${version}/`, redirectAllowed: () => false }), close: () => new Promise((resolve) => server.close(resolve)) };
}

// A home with serve's checkout unit and wrapper, and a checkout of owner/name that trusts `trusted`.
async function machine(name: string) {
  const home = join(dir, name);
  const checkout = join(home, "checkout");
  await mkdir(join(home, ".config", "systemd", "user"), { recursive: true });
  await mkdir(join(home, ".local", "bin"), { recursive: true });
  await mkdir(checkout, { recursive: true });
  await writeFile(join(home, ".config", "systemd", "user", "runnerbox-serve.service"), "ExecStart=node src/main.ts serve\n");
  await writeFile(join(home, ".local", "bin", "runnerbox"), "exec node checkout/src/main.ts\n");
  execFileSync("git", ["init", "-q", checkout]);
  execFileSync("git", ["-C", checkout, "remote", "add", "origin", "https://github.com/owner/name.git"]);
  await writeFile(join(checkout, "release-keys.json"), JSON.stringify({ keys: [{ id: "test", publicKey: trusted.publicKey.export({ type: "spki", format: "pem" }).toString() }] }));
  const systemctl: string[] = [];
  return { home, checkout, systemctl, run: async (args: string[]) => void systemctl.push(args.join(" ")) };
}

test("serve moves onto a checked, signed release, its unit and wrapper follow, and the git pull stops", async () => {
  const host = await releases(trusted);
  const { home, checkout, systemctl, run } = await machine("ok");
  try {
    const asked: string[] = [];
    const result = await switchServeToRelease({ checkout, home, node: "/opt/node/bin/node", source: host.source, newestNightly: async (repository) => (asked.push(repository), VERSION), systemctl: run });
    assert.deepEqual(result, { version: VERSION, sha256 });
    assert.deepEqual(asked, ["owner/name"]);
    assert.equal(await readFile(join(releaseDir(home), "runnerbox.js"), "utf8"), bundle);
    const unit = await readFile(join(home, ".config", "systemd", "user", "runnerbox-serve.service"), "utf8");
    assert.match(unit, /ExecStart=\/opt\/node\/bin\/node runnerbox\.js serve/);
    assert.match(unit, /WorkingDirectory=%h\/\.local\/share\/runnerbox\/release/);
    assert.equal(await readFile(join(home, ".config", "systemd", "user", "runnerbox-serve.service.checkout"), "utf8"), "ExecStart=node src/main.ts serve\n");
    assert.match(await readFile(join(home, ".local", "bin", "runnerbox"), "utf8"), /exec \/opt\/node\/bin\/node .*release\/runnerbox\.js "\$@"/);
    assert.deepEqual(systemctl, ["daemon-reload", "disable --now runnerbox-update.timer", "--no-block restart runnerbox-serve.service"]);
  } finally {
    await host.close();
  }
});

test("a release signed by a key the checkout doesn't trust is refused, and nothing changes", async () => {
  const host = await releases(stranger);
  const { home, checkout, systemctl, run } = await machine("forged");
  try {
    await assert.rejects(switchServeToRelease({ checkout, home, node: "/opt/node/bin/node", version: VERSION, source: host.source, systemctl: run }), /isn't signed by a key/);
    assert.equal(await stat(join(releaseDir(home), "runnerbox.js")).catch(() => null), null);
    assert.equal(await readFile(join(home, ".config", "systemd", "user", "runnerbox-serve.service"), "utf8"), "ExecStart=node src/main.ts serve\n");
    assert.deepEqual(systemctl, []);
  } finally {
    await host.close();
  }
});
