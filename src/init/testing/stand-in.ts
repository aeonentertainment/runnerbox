import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadLauncherConfig } from "../../launcher/launcher-config.ts";
import type { SetupStep } from "../../setup/setup-check.ts";
import { readAnswers } from "../answers.ts";
import { INIT_INSTALL, initPaths } from "../init-paths.ts";
import type { InitContext } from "../init-step.ts";

type Options = {
  // What GitHub says about owner/name without a token: 404 for private, 200 for public.
  anonymous?: number;
  // What the token is told about its scope's runner group, for an org.
  groupAllowsPublic?: boolean;
  // Tokens GitHub accepts, and those of them that can only read.
  goodTokens?: string[];
  readOnlyTokens?: string[];
  // A status GitHub answers every token request with, as when it's down.
  githubDown?: number;
  // Whether serve's App sign-in reaches the org.
  app?: boolean;
  // Whether this login has the libvirt group already, and whether sg can add it.
  sessionGroups?: boolean;
  sg?: boolean;
  createExit?: number;
  // A VM someone made by hand is already here, so create.sh refuses before changing anything.
  handMade?: boolean;
  // The runner registers, then exits at once, as one does with "Not configured".
  runnerExits?: boolean;
};

const ok = (id: string) => ({ id, title: id, verdict: "ok" as const });

// A 32 GiB, 8-CPU Ubuntu machine in a clone of owner/name that needs the VM tools installed, with
// GitHub, the VM over SSH, systemd and `up` all stood in for. `events` records, in order, every
// question and everything that would change the machine. `answers` is read as questions come, so a
// test can add to it between runs.
export async function standIn(t: { after: (fn: () => Promise<void>) => void }, answers: string[], options: Options = {}) {
  const { anonymous = 404, groupAllowsPublic = false, goodTokens = ["good-token"], readOnlyTokens = [], githubDown, app = false, sessionGroups = true, sg = true, createExit = 0, handMade = false, runnerExits = false } = options;
  // Real time, plus every wait init asked for, so a wait of minutes takes none.
  let skipped = 0;
  const clock = () => Date.now() + skipped;
  const home = await mkdtemp(join(tmpdir(), "init-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const paths = initPaths(home, {});
  const stateDir = join(home, "state");
  const events: string[] = [];
  const machine = { fixed: false, vm: handMade, images: new Set<string>(), active: false, createExit, handMade };

  const next = (question: string) => {
    events.push(`ask ${question}`);
    const answer = answers.shift();
    if (answer === undefined) throw new Error(`Asked more than the test answers: ${question}`);
    return answer;
  };
  const steps = (): SetupStep[] => [
    { id: "machine", title: "Machine", checks: [ok("system")] },
    { id: "vm-tools", title: "VM tools", checks: [machine.fixed ? ok("packages") : { id: "packages", title: "KVM and libvirt packages", verdict: "fixable", fix: { id: "vm-tools", sudo: true } }] },
  ];
  const github = async (url: string, init?: RequestInit) => {
    const token = new Headers(init?.headers).get("Authorization")?.replace("Bearer ", "") ?? null;
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (token === null) return anonymous === 200 ? json({ private: false }) : json({}, anonymous);
    if (githubDown) return json({}, githubDown);
    if (!goodTokens.includes(token) && !readOnlyTokens.includes(token)) return json({}, 401);
    if (url.includes("/actions/runners?")) return json({ total_count: 0, runners: [] });
    if (url.endsWith("/actions/runners/registration-token")) {
      if (init?.method !== "POST" || readOnlyTokens.includes(token)) return json({}, 403);
      events.push("github registration-token");
      return json({ token: "AAAA", expires_at: "2026-12-25T01:00:00Z" }, 201);
    }
    if (url.endsWith("/repos/owner/name")) return json({ private: true });
    if (url.includes("/runner-groups/1")) return json({ allows_public_repositories: groupAllowsPublic });
    return json({}, 404);
  };

  const context: InitContext = {
    paths,
    prompter: {
      say: (line) => void events.push(`say ${line}`),
      ask: async (question, suggested) => next(question) || suggested,
      confirm: async (question, suggested) => {
        const answer = next(question);
        return answer === "" ? suggested : answer === "y";
      },
      secret: async (question) => next(question),
      close: () => {},
      unattended: false,
    },
    probe: {
      user: "owner",
      run: async (command) => ({ code: 0, stdout: command === "nproc" ? "8\n" : "Avail\n500000000000\n", stderr: "" }),
      read: async (path) => (path === "/proc/meminfo" ? "MemTotal:       33554432 kB\n" : null),
      list: async () => [],
      exists: async () => false,
    },
    checkMachine: async () => steps(),
    system: {
      run: async (command, args) => {
        const line = [command, ...args].join(" ");
        const done = (code: number, stdout = "") => ({ code, stdout, stderr: "" });
        if (command === "git") return done(0, "git@github.com:owner/name.git\n");
        if (command === "id") return done(0, args.length > 1 || sessionGroups ? "owner libvirt kvm\n" : "owner\n");
        if (command === "sg") return done(sg ? 0 : 1);
        if (command === "ssh-keygen") {
          const key = args.at(-1) ?? "";
          await writeFile(key, "private\n");
          await writeFile(`${key}.pub`, "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIStandIn runnerbox-vm\n");
          return done(0);
        }
        if (command === "ssh") {
          const remote = args.at(-1) ?? "";
          // `runnerbox image`'s check of an image's label, as labelIn asks it.
          const labelled = /Config\.Labels "io\.runnerbox\.image"}}' '?([\w-]+)/.exec(remote)?.[1];
          if (labelled) return done(0, machine.vm && machine.images.has(labelled) ? `label ${labelled}@1.2.3\n` : "absent\n");
          const image = /docker image inspect '([^']+)'/.exec(remote)?.[1];
          return done(machine.vm && (image === undefined || machine.images.has(image)) ? 0 : 255);
        }
        if (command === "systemctl") {
          if (args[1] === "is-active") return done(machine.active ? 0 : 3, machine.active ? "active\n" : "inactive\n");
          events.push(line);
          if (args[1] === "restart") {
            machine.active = true;
            // `up` registers its first runner and says so in state.json.
            const slot = { slot: 1, phase: "registered", since: new Date(clock()).toISOString(), runner: "runnerbox-linux-1", detail: null };
            const kind = { name: "linux", label: "linux-box", image: "runnerbox-base", building: null, slots: [slot] };
            await mkdir(join(stateDir, INIT_INSTALL), { recursive: true });
            await writeFile(join(stateDir, INIT_INSTALL, "state.json"), JSON.stringify({ v: 1, install: INIT_INSTALL, pid: process.pid, startedAt: slot.since, updatedAt: slot.since, stopping: false, kinds: [kind] }));
          }
          if (args[1] === "disable" || args[1] === "stop") machine.active = false;
          return done(0);
        }
        return done(0);
      },
      stream: async (command, args) => {
        const line = [command, ...args].join(" ");
        events.push(`stream ${line}`);
        if (line.includes("virsh undefine")) {
          if (machine.handMade) throw new Error("init removed a VM it didn't make");
          machine.vm = false;
          machine.images.clear();
        }
        if (line.includes("create.sh")) {
          if (machine.handMade) return { code: 1, tail: ["Already exists: VM runnerbox. See Rebuilding in docs/linux-runners.md."] };
          // Past its check for leftovers, create.sh marks the VM as its own, then boots it and pins
          // its host key before waiting out the first boot.
          await writeFile(join(paths.vmDir, "started"), `${/RUNNERBOX_LAUNCH=(\w+)/.exec(line)?.[1] ?? "by hand"}\n`);
          machine.vm = true;
          await writeFile(paths.knownHosts, "192.168.122.10 ssh-ed25519 AAAA\n");
          if (machine.createExit !== 0) return { code: machine.createExit, tail: ["cloud-init failed on the first boot."] };
        }
        const tag = /docker build -t \S*?(runnerbox-[a-z]+)/.exec(line)?.[1];
        if (tag) machine.images.add(tag);
        return { code: 0, tail: [] };
      },
      sleep: async (ms) => {
        skipped += ms;
        // A runner that couldn't start is gone by the first wait: its slot backs off.
        const state = join(stateDir, INIT_INSTALL, "state.json");
        if (runnerExits) await writeFile(state, (await readFile(state, "utf8").catch(() => "")).replace('"phase":"registered"', '"phase":"backoff"')).catch(() => {});
      },
      now: clock,
      authorizeRoot: async () => void events.push("sudo"),
      runAsRoot: async (script) => {
        events.push(`root ${script.includes("apt-get install") ? "vm-tools" : "?"}`);
        machine.fixed = true;
        return 0;
      },
      fetch: async (input, init) => github(String(input), init),
      buildImages: async (runnerConfig) => {
        const config = await loadLauncherConfig(runnerConfig);
        const used = new Set(["runnerbox-base", ...("vm" in config ? config.runners.flatMap(({ image }) => (typeof image === "string" ? [image] : [])) : [])]);
        events.push(`build images ${[...used].join(" ")}`);
        for (const name of used) machine.images.add(name);
      },
      askServe: async (request) => {
        if (!app) throw new Error("runnerbox serve isn't signed in to GitHub.");
        events.push(`serve ${request.op}`);
        if (request.op === "mint") return { ok: true, runnerId: 7, jitConfig: "jit" };
        if (request.op === "remove") return { ok: true, removed: true };
        return { ok: true, busy: false };
      },
    },
    home,
    self: { node: "/usr/bin/node", file: "/opt/runnerbox/runnerbox.js" },
    stateDir,
    answers: async () => {
      const saved = await readAnswers(paths.answers);
      if (!saved) throw new Error("no answers");
      return saved;
    },
  };
  return { context, events, paths, machine };
}
