import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { buildInVm } from "./build-in-vm.ts";
import { hashContext } from "./context-hash.ts";
import { createTurns } from "../jobvm/in-turn.ts";
import { createImageKeeper } from "./image-keeper.ts";
import { lastGoodTag, recordedByAny } from "./last-good-tag.ts";
import { withRebuildPeriod } from "./rebuild-period.ts";
import { createSharedBuilds } from "./shared-builds.ts";

const dir = await mkdtemp(join(tmpdir(), "runnerbox-image-"));
after(() => rm(dir, { recursive: true }));

async function context(name: string, files: Record<string, string>) {
  const root = join(dir, name);
  for (const [path, contents] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), contents);
  }
  return root;
}

test("the context hash changes with any file's contents or mode, and only then", async () => {
  const files = { Dockerfile: "FROM runnerbox-base\n", "scripts/setup.sh": "echo hi\n" };
  const a = await context("a", files);
  const b = await context("b", files);
  assert.equal(await hashContext(a), await hashContext(b));

  await writeFile(join(b, "scripts/setup.sh"), "echo changed\n");
  assert.notEqual(await hashContext(a), await hashContext(b));

  const c = await context("c", files);
  await chmod(join(c, "scripts/setup.sh"), 0o755);
  assert.notEqual(await hashContext(a), await hashContext(c));
});

// `last` is the tag an earlier run recorded, and `hash` null stands for a context that's gone.
// `elsewhere` holds the tags other kinds name, and `writeFails` how many records fail.
// `turns` is the VM's queue, shared by keepers that share it, and `named` stands in for asking other kinds.
function keeper({
  inVm = [] as string[],
  builds = true,
  short = null as string | null,
  removable = true,
  last = null as string | null,
  elsewhere = new Set<string>(),
  writeFails = 0,
  turns = createTurns(),
  named = undefined as ((tag: string) => Promise<boolean>) | undefined,
} = {}) {
  const events: string[] = [];
  let hash: string | null = "aaaaaaaaaaaa1111";
  const recorded = { last };
  const image = createImageKeeper("app", {
    contextHash: async () => {
      if (hash === null) throw new Error("ENOENT: no such file or directory");
      return hash;
    },
    existsInVm: async (tag) => inVm.includes(tag),
    lastGood: {
      read: async () => recorded.last,
      write: async (tag) => {
        if (writeFails-- > 0) throw new Error("ENOSPC: no space left on device");
        recorded.last = tag;
      },
    },
    namedElsewhere: named ?? (async (tag) => elsewhere.has(tag)),
    inTurn: turns,
    build: async (tag) => {
      events.push(`build ${tag}`);
      if (builds) inVm.push(tag);
      return builds;
    },
    remove: async (tag) => {
      events.push(`remove ${tag}`);
      const at = inVm.indexOf(tag);
      if (removable && at >= 0) inVm.splice(at, 1);
      return removable;
    },
    roomForJob: async () => short,
    log: () => {},
    record: () => {},
    now: () => 0,
  });
  return { image, events, inVm, recorded, change: (next: string | null) => (hash = next) };
}

test("a missing tag is built once, and an existing one is used as is", async () => {
  const fresh = keeper();
  await fresh.image.refresh();
  await fresh.image.refresh();
  assert.equal(fresh.image.current(), "app:aaaaaaaaaaaa");
  assert.deepEqual(fresh.events, ["build app:aaaaaaaaaaaa"]);

  const existing = keeper({ inVm: ["app:aaaaaaaaaaaa"] });
  await existing.image.refresh();
  assert.equal(existing.image.current(), "app:aaaaaaaaaaaa");
  assert.deepEqual(existing.events, []);
});

test("a failed build or short memory keeps the current image", async () => {
  const failing = keeper({ builds: false });
  await failing.image.refresh();
  assert.equal(failing.image.current(), null);

  const short = keeper({ short: "the VM is short" });
  await short.image.refresh();
  assert.equal(short.image.current(), null);
  assert.deepEqual(short.events, []);
});

test("after a restart, a context that won't build, or is gone, serves the tag last used", async () => {
  const broken = keeper({ inVm: ["app:aaaaaaaaaaaa"], builds: false, last: "app:aaaaaaaaaaaa" });
  broken.change("bbbbbbbbbbbb2222");
  await broken.image.refresh();
  assert.equal(broken.image.current(), "app:aaaaaaaaaaaa");

  const gone = keeper({ inVm: ["app:aaaaaaaaaaaa"], last: "app:aaaaaaaaaaaa" });
  gone.change(null);
  await assert.rejects(gone.image.refresh(), /ENOENT/);
  assert.equal(gone.image.current(), "app:aaaaaaaaaaaa");
});

test("kinds whose contexts share an image name each fall back to their own tag, and one no longer in the VM isn't used", async () => {
  const inVm = ["app:aaaaaaaaaaaa", "app:cccccccccccc"];
  const first = keeper({ inVm, builds: false, last: "app:aaaaaaaaaaaa" });
  const second = keeper({ inVm, builds: false, last: "app:cccccccccccc" });
  for (const kind of [first, second]) {
    kind.change("bbbbbbbbbbbb2222");
    await kind.image.refresh();
  }
  assert.deepEqual([first.image.current(), second.image.current()], ["app:aaaaaaaaaaaa", "app:cccccccccccc"]);

  const removed = keeper({ builds: false, last: "app:aaaaaaaaaaaa" });
  await removed.image.refresh();
  assert.equal(removed.image.current(), null);
});

test("the tag a kind uses is recorded once it's current", async () => {
  const { image, recorded, change } = keeper();
  await image.refresh();
  change("bbbbbbbbbbbb2222");
  await image.refresh();
  assert.equal(recorded.last, "app:bbbbbbbbbbbb");
});

test("an old tag another kind still uses or falls back to isn't removed until none does", async () => {
  const elsewhere = new Set(["app:aaaaaaaaaaaa"]);
  const { image, events, inVm, change } = keeper({ elsewhere });
  await image.refresh();
  change("bbbbbbbbbbbb2222");
  await image.refresh();
  assert.ok(!events.includes("remove app:aaaaaaaaaaaa") && inVm.includes("app:aaaaaaaaaaaa"));
  elsewhere.clear();
  await image.prune();
  assert.ok(events.includes("remove app:aaaaaaaaaaaa"));
});

test("a kind taking a tag waits while another removes it, so it never uses one that's gone", async () => {
  const turns = createTurns();
  const inVm = ["app:aaaaaaaaaaaa"];
  const second = keeper({ inVm, turns });
  let racing: Promise<void> | null = null;
  // While the first kind checks whether anyone names its old tag, the second takes up that tag.
  const named = async () => {
    racing ??= second.image.refresh();
    for (let tick = 0; tick < 5; tick++) await new Promise((resolve) => setImmediate(resolve));
    return false;
  };
  const first = keeper({ inVm, turns, named });
  await first.image.refresh();
  first.change("bbbbbbbbbbbb2222");
  await first.image.refresh();
  await racing;
  const taken = second.image.current();
  assert.ok(taken === null || inVm.includes(taken), `the second kind uses ${taken}, which isn't in the VM`);
});

test("a record that couldn't be written is tried again at the next refresh", async () => {
  const { image, recorded } = keeper({ writeFails: 1 });
  await image.refresh();
  assert.equal(recorded.last, null);
  await image.refresh();
  assert.equal(recorded.last, "app:aaaaaaaaaaaa");
});

test("the recorded tag survives in its file, and anything else in it reads as none", async () => {
  const path = join(dir, "images", "linux.tag");
  const store = lastGoodTag(path, "app");
  assert.equal(await store.read(), null);
  await store.write("app:aaaaaaaaaaaa");
  assert.equal(await store.read(), "app:aaaaaaaaaaaa");
  assert.equal(await lastGoodTag(path, "other").read(), null);
  assert.equal(await recordedByAny([join(dir, "images", "missing.tag"), path], "app:aaaaaaaaaaaa"), true);
  await writeFile(path, "app:latest\n");
  assert.equal(await store.read(), null);
  assert.equal(await recordedByAny([path], "app:aaaaaaaaaaaa"), false);
});

test("a changed context swaps the tag, and the old one is removed once Docker allows it", async () => {
  const { image, events, change } = keeper({ removable: false });
  await image.refresh();
  change("bbbbbbbbbbbb2222");
  await image.refresh();
  await image.refresh();

  assert.equal(image.current(), "app:bbbbbbbbbbbb");
  assert.deepEqual(events.filter((event) => event.startsWith("remove")), ["remove app:aaaaaaaaaaaa", "remove app:aaaaaaaaaaaa"]);
});

test("the build streams the context to docker build in the VM", async () => {
  const root = await context("streamed", { Dockerfile: "FROM runnerbox-base\n" });
  const ssh = join(dir, "ssh");
  await writeFile(ssh, `#!/bin/bash\nprintf '%s\\n' "$@" > "${ssh}.args"\ncat > "${ssh}.tar"\nexit "\${FAKE_EXIT:-0}"\n`);
  await chmod(ssh, 0o755);
  const vm = { host: "ci@vm", keyFile: "/key", knownHostsFile: "/known" } as const;

  assert.equal(await buildInVm({ vm, context: root, tag: "app:abc", sshBinary: ssh }), true);
  assert.match(await readFile(`${ssh}.args`, "utf8"), /docker build -t 'app:abc' -\n$/);
  assert.match(execFileSync("tar", ["-tf", `${ssh}.tar`], { encoding: "utf8" }), /Dockerfile/);

  await buildInVm({ vm, context: root, tag: "app:abc", noCache: true, sshBinary: ssh });
  assert.match(await readFile(`${ssh}.args`, "utf8"), /docker build --no-cache -t 'app:abc' -\n$/);

  process.env.FAKE_EXIT = "1";
  assert.equal(await buildInVm({ vm, context: root, tag: "app:abc", sshBinary: ssh }), false);
  delete process.env.FAKE_EXIT;

  // From a git URL Docker fetches in the VM, labelled with what built it, nothing is streamed.
  assert.equal(await buildInVm({ vm, context: { git: "https://github.com/owner/name.git#v1.0.0:image" }, tag: "runnerbox-base", label: "io.runnerbox.image=runnerbox-base@1.0.0", sshBinary: ssh }), true);
  assert.match(await readFile(`${ssh}.args`, "utf8"), /docker build --label 'io\.runnerbox\.image=runnerbox-base@1\.0\.0' -t 'runnerbox-base' 'https:\/\/github\.com\/owner\/name\.git#v1\.0\.0:image'\n$/);
});

test("going back to an earlier context never removes the image now in use", async () => {
  const { image, events, change } = keeper({ removable: false });
  await image.refresh();
  change("bbbbbbbbbbbb2222");
  await image.refresh();
  change("aaaaaaaaaaaa1111");
  events.length = 0;
  await image.refresh();
  await image.refresh();

  assert.equal(image.current(), "app:aaaaaaaaaaaa");
  assert.ok(!events.includes("remove app:aaaaaaaaaaaa"));
});

test("a current image that vanished from the VM is rebuilt", async () => {
  const { image, events, inVm } = keeper();
  await image.refresh();
  inVm.length = 0;
  await image.refresh();
  assert.deepEqual(events, ["build app:aaaaaaaaaaaa", "build app:aaaaaaaaaaaa"]);
});

test("rebuildDays gives the image a new tag when a period starts, and only then", () => {
  const day = 86_400_000;
  const start = 3_000 * 7 * day; // the first moment of a 7-day period
  assert.equal(withRebuildPeriod("files", undefined, start), "files");
  assert.equal(withRebuildPeriod("files", 7, start), withRebuildPeriod("files", 7, start + 7 * day - 1));
  assert.notEqual(withRebuildPeriod("files", 7, start), withRebuildPeriod("files", 7, start + 7 * day));
  assert.notEqual(withRebuildPeriod("files", 7, start), withRebuildPeriod("other", 7, start));
});

test("kinds asking for the same tag at once share one build", async () => {
  const shared = createSharedBuilds();
  let builds = 0;
  let finish = (_ok: boolean) => {};
  const build = () => {
    builds++;
    return new Promise<boolean>((resolve) => (finish = resolve));
  };
  const first = shared("app:aaaa", build);
  const second = shared("app:aaaa", build);
  const other = shared("app:bbbb", async () => (builds++, true));
  finish(true);
  assert.deepEqual(await Promise.all([first, second, other]), [true, true, true]);
  assert.equal(builds, 2);

  // Once it settles, the next ask builds again, so a failed build is retried.
  await shared("app:aaaa", async () => (builds++, false));
  assert.equal(builds, 3);
});
