import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createBaseKeeper } from "./base-keeper.ts";
import { type BaseFiles, baseHash, imagesNamed, readBaseFiles, withBase } from "./base-images.ts";

const files: BaseFiles = { Dockerfile: { text: "FROM ubuntu\n", executable: false }, "entry.sh": { text: "#!/bin/sh\n", executable: true } };
const HASH = baseHash(files);
const OLD = "a".repeat(64);

test("a kind names runnerbox's images by name or :latest, and another tag of one is someone else's", () => {
  assert.deepEqual(imagesNamed("runnerbox-base"), ["runnerbox-base"]);
  assert.deepEqual(imagesNamed("FROM runnerbox-base:latest\nRUN true"), ["runnerbox-base"]);
  assert.deepEqual(imagesNamed("FROM runnerbox-base-docker"), ["runnerbox-base-docker"]);
  assert.deepEqual(imagesNamed("FROM runnerbox-base:2024\nFROM example/runnerbox-base"), []);
});

test("a context's tag moves with runnerbox's base under it, and stays as it was over none", () => {
  assert.equal(withBase("c".repeat(64), null), "c".repeat(64));
  assert.notEqual(withBase("c".repeat(64), HASH), withBase("c".repeat(64), OLD));
});

test("the repository's image folder gives the base its own files, without the images on it", async () => {
  const root = join(import.meta.dirname, "../../image");
  const read = await readBaseFiles(root);
  assert.deepEqual(Object.keys(read), ["Dockerfile"]);
  assert.equal(read.Dockerfile?.text, await readFile(join(root, "Dockerfile"), "utf8"));
});

type Image = { labels: Record<string, string> };
// A VM's Docker as the keeper's commands see it: images by ID, and runnerbox-base's tags pointing at them.
function fakeVm({ images = {} as Record<string, Image>, tags = {} as Record<string, string>, builds = true, short = null as string | null, failOn = null as string | null, afterBuild = (_refs: Map<string, string>) => {}, pinned = [] as string[] } = {}) {
  const byId = new Map(Object.entries(images));
  const refs = new Map(Object.entries(tags));
  const done: string[] = [];
  const statuses: string[] = [];
  const logs: string[] = [];
  let next = 0;
  const args = (command: string) => [...command.matchAll(/'([^']*)'/g)].map((match) => match[1] ?? "");
  const read = async (command: string) => {
    if (failOn !== null && command.startsWith(failOn)) throw new Error("ssh failed");
    const [, ref = ""] = args(command).length > 1 ? args(command) : ["", args(command)[0] ?? ""];
    if (command.startsWith("docker image ls")) return [...refs].map(([tag, id]) => `${tag} ${id}`).join("\n");
    if (command.startsWith("docker image inspect")) {
      const labels = byId.get(refs.get(ref.split(":")[1] ?? "") ?? "")?.labels ?? {};
      return `${labels["io.runnerbox.base"] ?? "<no value>"} ${labels["io.runnerbox.base.install"] ?? "<no value>"}\n`;
    }
    const [from = "", to = ""] = args(command);
    if (command.startsWith("docker tag")) {
      done.push(`tag ${from} ${to}`);
      refs.set(to.split(":")[1] ?? "latest", refs.get(from.split(":")[1] ?? "") ?? "");
      return "";
    }
    if (command.startsWith("docker image rm")) {
      done.push(`rm ${from}`);
      refs.delete(from.split(":")[1] ?? "");
      return "";
    }
    throw new Error(`unexpected ${command}`);
  };
  const keeper = (install = "example") =>
    createBaseKeeper({
      install,
      files,
      pinned: async () => new Set(pinned),
      read,
      build: async (dir, tag) => {
        const dockerfile = await readFile(join(dir, "Dockerfile"), "utf8");
        done.push(`build ${tag}${((await stat(join(dir, "entry.sh"))).mode & 0o100) !== 0 ? " +x" : ""}`);
        if (!builds) return false;
        const [, hash = "", owner = ""] = /LABEL io\.runnerbox\.base=(\w+) io\.runnerbox\.base\.install="([^"]*)"/.exec(dockerfile) ?? [];
        const id = `sha256:new${(next += 1)}`;
        byId.set(id, { labels: { "io.runnerbox.base": hash, "io.runnerbox.base.install": owner } });
        refs.set(tag.split(":")[1] ?? "", id);
        afterBuild(refs);
        return true;
      },
      roomForJob: async () => short,
      report: (status) => statuses.push(status),
      log: (line) => logs.push(line),
      record: () => {},
      now: () => 0,
    });
  return { refs, done, statuses, logs, keeper };
}
const ours = (hash: string, install = "example"): Image => ({ labels: { "io.runnerbox.base": hash, "io.runnerbox.base.install": install } });

test("a missing base is built from this release's files with its labels, then tagged as the base", async () => {
  const vm = fakeVm();
  const keeper = vm.keeper();
  assert.deepEqual(await keeper.look(), { present: false });
  await keeper.refresh();
  assert.deepEqual(vm.done, [`build runnerbox-base:${HASH.slice(0, 12)} +x`, `tag runnerbox-base:${HASH.slice(0, 12)} runnerbox-base`]);
  assert.deepEqual([keeper.hash(), keeper.tagFor("runnerbox-base:latest"), vm.statuses.at(-1)], [HASH, `runnerbox-base:${HASH.slice(0, 12)}`, "current"]);
  await keeper.refresh();
  assert.equal(vm.done.filter((each) => each.startsWith("build")).length, 1, "a current base isn't built again");
});

test("runnerbox's older base is replaced and its tag removed; a build that fails leaves it in place", async () => {
  const old = { images: { "sha256:old": ours(OLD) }, tags: { latest: "sha256:old", [OLD.slice(0, 12)]: "sha256:old" } };
  const failing = fakeVm({ ...old, builds: false });
  const keeper = failing.keeper();
  await keeper.look();
  await keeper.refresh();
  assert.deepEqual([failing.refs.get("latest"), keeper.hash(), failing.statuses.at(-1)], ["sha256:old", OLD, "failed"]);
  const working = fakeVm(old);
  await working.keeper().refresh();
  assert.equal(working.refs.get("latest"), working.refs.get(HASH.slice(0, 12)));
  assert.ok(working.done.includes(`rm runnerbox-base:${OLD.slice(0, 12)}`), "the old release's tag is removed once nothing uses it");
});

test("a base runnerbox can't prove is its own is left alone: one without the label, one built on it, or another install's", async () => {
  const cases = [
    // Built by hand, with no label.
    { images: { "sha256:hand": { labels: {} } }, tags: { latest: "sha256:hand" } },
    // Built FROM runnerbox's base, so it inherits the label, and tagged as the base: no managed tag has its ID.
    { images: { "sha256:old": ours(OLD), "sha256:child": ours(OLD) }, tags: { latest: "sha256:child", [OLD.slice(0, 12)]: "sha256:old" } },
  ];
  for (const vm of cases.map((each) => fakeVm(each))) {
    const keeper = vm.keeper();
    await keeper.refresh();
    await keeper.refresh();
    assert.deepEqual(vm.done, [], "nothing built, tagged or removed");
    assert.deepEqual([keeper.hash(), keeper.usable(), vm.statuses.at(-1)], [null, true, "not_ours"]);
    assert.equal(vm.logs.filter((line) => line.includes("docker image rm runnerbox-base")).length, 1, "how to hand it over, said once");
  }
  const other = fakeVm({ images: { "sha256:theirs": ours(OLD, "other") }, tags: { latest: "sha256:theirs", [OLD.slice(0, 12)]: "sha256:theirs" } });
  await other.keeper().refresh();
  assert.deepEqual([other.done, other.statuses.at(-1)], [[], "other_install"]);
});

test("a look that fails changes nothing, and a build waits for memory as other builds do", async () => {
  const failing = fakeVm({ images: { "sha256:old": ours(OLD) }, tags: { latest: "sha256:old", [OLD.slice(0, 12)]: "sha256:old" }, failOn: "docker image inspect" });
  await assert.rejects(failing.keeper().refresh(), /ssh failed/);
  assert.deepEqual(failing.done, []);
  const short = fakeVm({ short: "the VM has 900 MiB available, under its 2048 MiB floor" });
  await short.keeper().refresh();
  assert.deepEqual([short.done, short.statuses.at(-1)], [[], "waiting"]);
});

test("a base built but not yet published when up was stopped is published, not built again or removed", async () => {
  const vm = fakeVm({ images: { "sha256:old": ours(OLD), "sha256:new": ours(HASH) }, tags: { latest: "sha256:old", [OLD.slice(0, 12)]: "sha256:old", [HASH.slice(0, 12)]: "sha256:new" } });
  await vm.keeper().refresh();
  assert.ok(!vm.done.some((each) => each.startsWith("build") || each === `rm runnerbox-base:${HASH.slice(0, 12)}`));
  assert.equal(vm.refs.get("latest"), "sha256:new");
});

test("a tag of this release's name that runnerbox didn't build, or a base changed during the build, is never written over", async () => {
  const taken = fakeVm({ images: { "sha256:hand": { labels: {} } }, tags: { [HASH.slice(0, 12)]: "sha256:hand" } });
  await taken.keeper().refresh();
  assert.deepEqual(taken.done, []);
  const changed = fakeVm({ afterBuild: (refs) => refs.set("latest", "sha256:someone") });
  await changed.keeper().refresh();
  assert.equal(changed.refs.get("latest"), "sha256:someone", "a base someone tagged during the build stays");
  assert.ok(!changed.done.some((each) => each.startsWith("tag")));
});

test("an older tag a kind names by its hash is never removed", async () => {
  const vm = fakeVm({ images: { "sha256:old": ours(OLD) }, tags: { latest: "sha256:old", [OLD.slice(0, 12)]: "sha256:old" }, pinned: [OLD.slice(0, 12)] });
  await vm.keeper().refresh();
  assert.equal(vm.refs.get("latest"), vm.refs.get(HASH.slice(0, 12)));
  assert.ok(!vm.done.includes(`rm runnerbox-base:${OLD.slice(0, 12)}`));
});
