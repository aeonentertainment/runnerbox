import type { Evidence, InboxItem, InstallState } from "@runnerbox/contracts";
import { compareVersions, isExactVersion } from "../update/supervisor/version.ts";
import { DAY_MS, listed } from "./jobs.ts";

// A date GitHub set shows this long before it, so there's time to act.
const WARN_DAYS = 30;
// With no date set, a newer runner that has been out this long gets a quiet line.
const QUIET_AFTER_DAYS = 30;
const NO_EVIDENCE: Omit<Evidence, "reasons"> = { steps: [], attempts: [], machine: null, launcher: [], durations: [], breakdown: [] };
const day = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

type Kind = InstallState["kinds"][number];
// Where this server's release came from, for the commands that rebuild runnerbox's images.
export type Release = { readonly repository: string | null; readonly version: string };

// Whether runner version `a` comes after `b`, part by part as numbers, as runner releases are
// ordered. Null when either isn't digits and dots, so nothing is said either way.
const isNewer = (a: string, b: string) => {
  if (!/^\d+(?:\.\d+)*$/.test(a) || !/^\d+(?:\.\d+)*$/.test(b)) return null;
  const [left, right] = [a.split(".").map(Number), b.split(".").map(Number)];
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
};

// What moves a kind's runner, by how it got there. runnerbox's images are rebuilt in the VM from
// this release's files, the base first, as docs/linux-runners.md shows.
function action(kind: Kind, mac: boolean, release: Release) {
  if (mac) return "Update runnerbox if a newer release is out, then run `runnerbox host render` and its setup.sh again on the Mac; `up` can't run setup itself, since it needs root.";
  const source = release.repository === null ? null : `https://github.com/${release.repository}.git#v${release.version}`;
  const build = (name: string, dir: string) => (source === null ? `docker build -t ${name}` : `docker build -t ${name} ${source}:${dir}`);
  const base = build("runnerbox-base", "image");
  const how = source === null ? " from runnerbox's image/ folder, as docs/linux-runners.md shows" : "";
  const image = kind.image ?? "";
  // With job VMs, jobs run from a copy of the builder's disk, and `up` copies an image built in the
  // builder by hand only when it starts.
  const jobVm = kind.runsIn === "job_vm" ? " Then restart `up`, since job VMs take an image built in the builder by hand only once it restarts." : "";
  if (image.startsWith("runnerbox-base-docker")) return `Rebuild runnerbox-base, then runnerbox-base-docker, in the VM${how}: \`${base}\`, then \`${build("runnerbox-base-docker", "image/docker")}\`.${jobVm}`;
  if (image.startsWith("runnerbox-dev")) return `Rebuild runnerbox-base, then runnerbox-dev, in the VM${how}: \`${base}\`, then \`${build("runnerbox-dev", "image/dev")}\`.${jobVm}`;
  if (image.startsWith("runnerbox-base")) return `Rebuild runnerbox-base in the VM${how}: \`${base}\`.${jobVm}`;
  return `Rebuild this kind's image with a newer GitHub Actions runner. One built FROM runnerbox-base needs runnerbox-base rebuilt first${how}: \`${base}\`.${jobVm}`;
}

// One kind's runner, if it's behind: with the date GitHub set for its version once that's near,
// or, with no date, once a newer runner has been out a while or a Mac's isn't its runnerbox's.
function behind(kind: Kind, install: InstallState, now: number, release: Release) {
  const tool = kind.tools?.find((each) => each.name === "runner");
  if (tool === undefined) return null;
  const { version, pinned } = tool;
  const mac = pinned !== undefined;
  const ends = kind.runnerEnd !== undefined && kind.runnerEnd.version === version ? kind.runnerEnd.endsAt : null;
  if (ends !== null) {
    const at = Date.parse(ends);
    return now >= at - WARN_DAYS * DAY_MS ? { kind: kind.name, version, ends: at, quietSince: null, action: action(kind, mac, release) } : null;
  }
  const newest = install.newestRunner;
  const macBehind = mac && (version === null || isNewer(pinned, version) === true);
  const newer = version !== null && newest !== undefined && isNewer(newest.version, version) === true;
  const outSince = newer && newest !== undefined ? Date.parse(newest.releasedAt) + QUIET_AFTER_DAYS * DAY_MS : null;
  if (macBehind) return { kind: kind.name, version, ends: null, quietSince: Date.parse(install.startedAt), action: action(kind, mac, release) };
  if (outSince === null || now < outSince) return null;
  return { kind: kind.name, version, ends: null, quietSince: outSince, action: action(kind, mac, release) };
}

// An updated runnerbox.js does nothing for the runners until `up` restarts on it, so when the
// runners started on an older release than the server's, restarting them comes first. A server
// rolled back to an older release than the runners' says nothing of it.
function restartFirst(install: InstallState, release: Release) {
  // runnerbox's own releases compare as the updater does, nightlies included.
  if (install.version === undefined || !isExactVersion(install.version) || !isExactVersion(release.version) || compareVersions(release.version, install.version) <= 0) return null;
  return `This machine has runnerbox ${release.version}, but its runners started on ${install.version}, and use the newer one only once they restart. Restart them from Settings, About, which waits until no job runs; if they're still behind after that, `;
}

const whom = (install: InstallState, kinds: ReadonlyArray<string>, all: number) => (kinds.length === all ? `${install.install}'s runners` : `the ${listed([...kinds])} runners on ${install.install}`);

// One item for each machine with runners GitHub will stop, or has stopped, sending jobs to, by
// the date GitHub set for each kind's version: only the kinds past theirs block, and the item's
// time is the latest date passed, so a later kind's date ends a snooze. Without dates it's a quiet
// line, never blocking. Its time is never later than now, so it holds still between reads.
export function runnerItems(installs: ReadonlyArray<InstallState>, now: number, release: Release): InboxItem[] {
  return installs.flatMap((install): InboxItem[] => {
    const runners = install.kinds.filter((kind) => kind.tools?.some((tool) => tool.name === "runner"));
    const found = runners.flatMap((kind) => {
      const why = behind(kind, install, now, release);
      return why === null ? [] : [why];
    });
    if (found.length === 0) return [];
    const dated = found.flatMap((each) => (each.ends === null ? [] : [{ ...each, ends: each.ends }])).toSorted((a, b) => a.ends - b.ends);
    const shown = dated.length > 0 ? dated : found;
    const restart = restartFirst(install, release);
    const steps = [...new Set(shown.map((each) => each.action))].join(" ");
    const action = restart === null ? steps : `${restart}${steps.charAt(0).toLowerCase()}${steps.slice(1)}`;
    const reasons = found.map((each) => `${each.kind}: runner ${each.version ?? "of unknown version"}${each.ends === null ? ", no date from GitHub" : `, GitHub stops it ${new Date(each.ends).toISOString()}`}`);
    const base = { id: `runner_behind:${install.install}`, kind: "runner_behind", verdict: null, repo: null, install: install.install, action, evidence: { ...NO_EVIDENCE, reasons } } as const;
    if (dated.length === 0) {
      const versions = listed([...new Set(found.map((each) => each.version ?? "of unknown version"))]);
      const newest = install.newestRunner;
      const since = Math.min(now, ...found.map((each) => each.quietSince ?? now));
      return [
        {
          ...base,
          group: "quiet",
          quiet: "runner_newer",
          title: `A newer runner is out for ${whom(install, found.map((each) => each.kind), runners.length)}`,
          happened: `Runner ${versions}${newest === undefined ? " isn't the one its runnerbox installs" : `, and ${newest.version} is out`}. GitHub will stop sending jobs to it at some point; it hasn't set a date yet.`,
          why: "GitHub stops sending jobs to old runner versions on a schedule it sets for each, so a runner that stays behind stops getting jobs one day.",
          at: new Date(since).toISOString(),
        },
      ];
    }
    const past = dated.filter((each) => each.ends <= now);
    const soon = dated.filter((each) => each.ends > now);
    const stopped = past.length === 0 ? null : `GitHub stopped sending jobs to ${whom(install, past.map((each) => each.kind), runners.length)}`;
    const next = soon[0];
    const stops = next === undefined ? null : `GitHub stops sending jobs to ${whom(install, soon.filter((each) => each.ends === next.ends).map((each) => each.kind), runners.length)} on ${day(next.ends)}`;
    const latestPast = past.at(-1);
    return [
      {
        ...base,
        group: "needs_you",
        quiet: null,
        title: [stopped, stops === null ? null : stopped === null ? stops : stops.replace(/^GitHub stops/, "and stops")].filter((each) => each !== null).join(", "),
        happened: dated.map((each) => `${each.kind}'s runner ${each.version} ${each.ends <= now ? "reached" : "reaches"} the end GitHub set for it on ${day(each.ends)}.`).join(" "),
        why: "GitHub enforces the date it sets for each runner version, so no job reaches a runner after it, whatever the workflow says.",
        cost: past.length > 0 ? { level: "blocking", text: `No jobs reach ${whom(install, past.map((each) => each.kind), runners.length)}` } : { level: "nothing_yet", text: `Jobs stop ${day(next?.ends ?? now)}` },
        // The latest date passed, so each kind's date ends a snooze; before any, when the first came within 30 days.
        at: new Date(Math.min(now, latestPast !== undefined ? latestPast.ends : (dated[0]?.ends ?? now) - WARN_DAYS * DAY_MS)).toISOString(),
      },
    ];
  });
}
