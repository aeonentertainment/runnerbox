import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { shellQuote } from "../launcher/docker-command.ts";
import type { LauncherEvent } from "../tracking/launcher-event.ts";
import { BASE_NAME, type BaseFiles, baseHash, HASH_LABEL, INSTALL_LABEL } from "./base-images.ts";

// Where the base stands, for the app: built from this release's files, being built, waiting for
// memory, failed (the last one stays), an image of that name runnerbox didn't build, or one
// another install on this VM keeps. Only one install per VM keeps it.
export type BaseStatus = "current" | "building" | "waiting" | "failed" | "not_ours" | "other_install";

type BaseActions = {
  install: string;
  files: BaseFiles;
  // The hashes of runnerbox-base's tags the kinds name themselves, such as `runnerbox-base:<hash>`,
  // which are never removed.
  pinned: () => Promise<ReadonlySet<string>>;
  // Runs a command in the VM, or the builder with job VMs, and gives what it printed. It rejects
  // when the command fails, and then nothing more is done until the next pass.
  read: (command: string) => Promise<string>;
  // Builds the context in `dir` into `tag` in the VM. False when the build fails.
  build: (dir: string, tag: string) => Promise<boolean>;
  // Why there's no memory for a build right now, or null when there is.
  roomForJob: () => Promise<string | null>;
  report: (status: BaseStatus) => void;
  log: (message: string) => void;
  record: (event: LauncherEvent) => void;
  now: () => number;
};

const q = shellQuote;
const SHORT = /^[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;

// A tag `up` built: `runnerbox-base:<12 hex>` whose label holds the hash it starts with. A label
// alone proves nothing, since an image built FROM the base inherits it; a tag and its label agreeing does.
type Managed = { readonly tag: string; readonly id: string; readonly hash: string; readonly install: string };

// Keeps runnerbox-base in step with this release's files, so updating runnerbox is all it takes to
// move jobs onto a newer GitHub Actions runner. The base is built into `runnerbox-base:<hash>`, then
// tagged `runnerbox-base`, so a failed build leaves the last one in place. `runnerbox-base` is
// runnerbox's only while it's the same image as one of those tags; any other image of that name,
// or one another install keeps, is left as it is.
export function createBaseKeeper(actions: BaseActions) {
  const { install, files, pinned, read, build, roomForJob, report, log, record, now } = actions;
  const wanted = baseHash(files);
  // The hash of the base new containers use, once it's proven runnerbox's and this install's.
  let current: string | null = null;
  // An image of the name that isn't this install's, which kinds still start from.
  let foreign = false;
  let warned = false;

  // What the VM has under the name: every tag's image ID, then each managed tag proven by its label.
  const look = async () => {
    const lines = (await read(`docker image ls --no-trunc --format '{{.Tag}} {{.ID}}' ${q(BASE_NAME)}`)).split("\n").map((line) => line.trim().split(" "));
    const tags = new Map(lines.flatMap(([tag, id]) => (tag && id ? [[tag, id] as const] : [])));
    const managed: Managed[] = [];
    for (const [tag, id] of tags) {
      if (!SHORT.test(tag)) continue;
      const [hash = "", owner = ""] = (await read(`docker image inspect -f '{{index .Config.Labels "${HASH_LABEL}"}} {{index .Config.Labels "${INSTALL_LABEL}"}}' ${q(`${BASE_NAME}:${tag}`)}`)).trim().split(" ");
      if (HASH.test(hash) && hash.startsWith(tag)) managed.push({ tag, id, hash, install: owner });
    }
    const latest = tags.get("latest") ?? null;
    // This release's tag, if something is there under it: runnerbox's when its label proves it.
    const wantedTag = wanted.slice(0, 12);
    const mine = managed.find((each) => each.tag === wantedTag && each.install === install) ?? null;
    return { latest, managed, used: managed.find((each) => each.id === latest) ?? null, mine, wantedTaken: tags.has(wantedTag) && mine === null };
  };
  // `latest` may be replaced only while it's absent or this install's own base.
  const latestIsMine = (seen: Awaited<ReturnType<typeof look>>) => seen.latest === null || (seen.used !== null && seen.used.install === install);

  // Writes the base's files with its labels added, builds them, and tags the result as the base.
  const buildBase = async () => {
    const dir = await mkdtemp(join(tmpdir(), "runnerbox-base-"));
    try {
      for (const [path, file] of Object.entries(files)) {
        await mkdir(dirname(join(dir, path)), { recursive: true });
        const text = path === "Dockerfile" ? `${file.text.trimEnd()}\nLABEL ${HASH_LABEL}=${wanted} ${INSTALL_LABEL}=${JSON.stringify(install)}\n` : file.text;
        await writeFile(join(dir, path), text);
        if (file.executable) await chmod(join(dir, path), 0o755);
      }
      const tag = `${BASE_NAME}:${wanted.slice(0, 12)}`;
      const startedAt = now();
      const ok = await build(dir, tag);
      record({ event: "image_build", tag, startedAt: new Date(startedAt).toISOString(), durationMs: now() - startedAt, ok });
      return ok;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };

  // This install's managed tags other than the one `latest` is, this release's, and any a kind
  // names by tag, removed if no container uses them. This release's stays, so a build cut short
  // before it was published isn't lost.
  const prune = async (managed: ReadonlyArray<Managed>, keep: string | null) => {
    const named = await pinned();
    for (const each of managed) {
      if (each.install === install && each.tag !== keep && each.hash !== wanted && !named.has(each.tag)) await read(`docker image rm ${q(`${BASE_NAME}:${each.tag}`)} >/dev/null 2>&1 || true`);
    }
  };

  async function pass() {
    const seen = await look();
    const { latest, managed, used } = seen;
    foreign = latest !== null && (used === null || used.install !== install);
    if (latest !== null && used === null) {
      current = null;
      report("not_ours");
      if (!warned) log(`image: ${BASE_NAME} in the VM wasn't built by runnerbox, so it's left as it is and not kept current. To hand it over, run \`docker image rm ${BASE_NAME}\` in the VM.`);
      warned = true;
      return;
    }
    warned = false;
    if (used !== null && used.install !== install) {
      current = null;
      report("other_install");
      return log(`image: ${BASE_NAME} in the VM is kept by the install ${used.install}, so this one leaves it as it is. Only one install on a VM keeps it.`);
    }
    current = used?.hash ?? null;
    if (current === wanted) {
      report("current");
      return prune(managed, used?.tag ?? null);
    }
    // Old tags go first, so a full disk has their room for the build.
    await prune(managed, used?.tag ?? null);
    // Something else under this release's tag is never built over.
    if (seen.wantedTaken) {
      report("not_ours");
      return log(`image: ${BASE_NAME}:${wanted.slice(0, 12)} in the VM wasn't built by runnerbox, so it isn't built over. Remove it with \`docker image rm ${BASE_NAME}:${wanted.slice(0, 12)}\` in the VM to hand it over.`);
    }
    if (seen.mine === null) {
      const short = await roomForJob();
      if (short) {
        report("waiting");
        return log(`image: not building ${BASE_NAME} for this release yet: ${short}`);
      }
      log(`image: building ${BASE_NAME} from this release's files`);
      report("building");
      if (!(await buildBase())) {
        report("failed");
        return log(`image: ${BASE_NAME} failed to build, so ${current === null ? "kinds that need it wait for it" : "jobs keep the one there"}; it's tried again in 5 minutes`);
      }
    }
    // Looked at again just before publishing, so neither tag is one someone else put there meanwhile.
    const fresh = await look();
    if (fresh.mine === null || !latestIsMine(fresh)) {
      report("failed");
      return log(`image: ${BASE_NAME} changed in the VM while this release's was built, so it isn't published; it's looked at again in 5 minutes`);
    }
    await read(`docker tag ${q(`${BASE_NAME}:${wanted.slice(0, 12)}`)} ${q(BASE_NAME)}`);
    current = wanted;
    report("current");
    // The base it replaced goes too, unless a container still runs on it, from what the VM has now.
    await prune(fresh.managed, wanted.slice(0, 12));
  }

  // One pass at a time: a check that comes while the base is building waits for that pass.
  let running: Promise<void> | null = null;
  const refresh = () => (running ??= pass().finally(() => (running = null)));

  return {
    refresh,
    // Reads what the VM has, before any kind works out its tag, without building anything.
    look: async () => {
      const { latest, used } = await look();
      current = used !== null && used.install === install ? used.hash : null;
      foreign = latest !== null && current === null;
      return { present: latest !== null };
    },
    // Whether new containers can start from the base: runnerbox's is there, or someone else's is.
    usable: () => current !== null || foreign,
    // The hash of runnerbox's base new containers use, or null when there's none of this install's.
    hash: () => current,
    // The tag new containers use for a prebuilt `reference` naming the base: its hashed tag, which
    // changes when the base does, so waiting runners move onto it. Null for any other reference.
    tagFor: (reference: string) => (current !== null && (reference === BASE_NAME || reference === `${BASE_NAME}:latest`) ? `${BASE_NAME}:${current.slice(0, 12)}` : null),
  };
}

export type BaseKeeper = ReturnType<typeof createBaseKeeper>;
