import { type } from "arktype";
import { GITHUB_API, githubHeaders } from "./github-client.ts";
import { GitHubRefused, retryAfterMs } from "./github-refused.ts";

const Registration = type({ encoded_jit_config: "string", runner: { id: "number" } });

// Every org and repo has this group, and it's the one runners are minted into.
export const DEFAULT_RUNNER_GROUP_ID = 1;

export type RunnerScope = { org: string } | { repo: string };

type RegistrationRequest = {
  scope: RunnerScope;
  token: string;
  runnerName: string;
  label: string;
};

const runnersPath = (scope: RunnerScope) =>
  `${GITHUB_API}/${"org" in scope ? `orgs/${scope.org}` : `repos/${scope.repo}`}/actions/runners`;

// Asks GitHub for a registration that works for one job. Treat `jitConfig` as a secret.
export async function mintRegistration({ scope, token, runnerName, label }: RegistrationRequest) {
  const response = await fetch(`${runnersPath(scope)}/generate-jitconfig`, {
    method: "POST",
    headers: githubHeaders(token),
    body: JSON.stringify({
      name: runnerName,
      runner_group_id: DEFAULT_RUNNER_GROUP_ID,
      labels: ["self-hosted", label],
      work_folder: "_work",
    }),
  });
  if (!response.ok) throw new Error(`GitHub returned ${response.status}`);

  const body = Registration(await response.json());
  if (body instanceof type.errors) throw new Error("GitHub's response had no registration");
  return { runnerId: body.runner.id, jitConfig: body.encoded_jit_config };
}

// What removing a runner came to. GitHub refuses, with a 422, to remove one that is running a job.
export type Removal = "removed" | "busy" | "gone";

// A removal that hangs is given up on after this, so the caller can try again.
const REMOVE_TIMEOUT_MS = 30_000;

// Removes a runner that hasn't taken a job yet. Throws when GitHub can't say, so callers can try
// again, with how long GitHub asked them to wait when it did.
// `signal` lets the caller give up sooner than the timeout.
export async function removeRunner({ scope, token, runnerId, signal }: { scope: RunnerScope; token: string; runnerId: number; signal?: AbortSignal | undefined }): Promise<Removal> {
  const deadline = AbortSignal.timeout(REMOVE_TIMEOUT_MS);
  const response = await fetch(`${runnersPath(scope)}/${runnerId}`, { method: "DELETE", headers: githubHeaders(token), signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
  if (response.ok) return "removed";
  if (response.status === 422) return "busy";
  if (response.status === 404) return "gone";
  throw new GitHubRefused(`GitHub returned ${response.status}`, retryAfterMs(response));
}

const RunnerPage = type({ runners: type({ id: "number", name: "string", status: "string", busy: "boolean" }).array() });

// The scope's runners, a page at a time, at most a thousand.
async function* runnerPages(scope: RunnerScope, token: string) {
  for (let page = 1; page <= 10; page++) {
    const response = await fetch(`${runnersPath(scope)}?per_page=100&page=${page}`, { headers: githubHeaders(token) });
    if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
    const body = RunnerPage(await response.json());
    if (body instanceof type.errors) throw new Error("GitHub's response had no runners");
    yield body.runners;
    if (body.runners.length < 100) return;
  }
}

// Whether GitHub says any of these runners is running a job. Fails when GitHub can't say, which
// callers take as busy.
export async function anyRunnerBusy({ scope, token, runnerIds }: { scope: RunnerScope; token: string; runnerIds: ReadonlyArray<number> }) {
  const wanted = new Set(runnerIds);
  if (wanted.size === 0) return false;
  for await (const runners of runnerPages(scope, token)) {
    if (runners.some((runner) => wanted.has(runner.id) && runner.busy)) return true;
  }
  return false;
}

type DeadRunners = { scope: RunnerScope; token: string; prefix: string; before: number };

// Removes the runners an earlier `up` registered and never got to remove, as when the machine lost
// power, and returns their names. `prefix` is one kind's `<install>-<kind>`, which must be the
// whole name before its slot and time, so `box` never matches `box-2`. `before` is in epoch
// seconds: a runner that hasn't connected yet also reads as offline, so newer ones are left alone.
export async function removeDeadRunners({ scope, token, prefix, before }: DeadRunners) {
  const dead: { id: number; name: string }[] = [];
  for await (const runners of runnerPages(scope, token)) {
    for (const { id, name, status, busy } of runners) {
      const [, minted, time] = /^(.+)-\d+-(\d{10})$/.exec(name) ?? [];
      if (status === "offline" && !busy && minted === prefix && Number(time) < before) dead.push({ id, name });
    }
  }
  const removed: string[] = [];
  for (const { id, name } of dead) {
    // One GitHub refuses, or that went in the meantime, doesn't keep the others listed.
    if ((await removeRunner({ scope, token, runnerId: id }).catch(() => null)) === "removed") removed.push(name);
  }
  return removed;
}

const Deprecation = type({ runtime_deprecates_at: "string | null" });
export const RUNNER_VERSION = /^\d+(?:\.\d+){1,3}$/;

// When GitHub stops sending jobs to runners of `version` in this scope, from its own schedule, or
// null when none is set. It needs the same rights as registering runners there. Throws when GitHub
// can't say, with how long it asked callers to wait when it did.
export async function runnerEnd({ scope, token, version }: { scope: RunnerScope; token: string; version: string }) {
  if (!RUNNER_VERSION.test(version)) throw new Error(`${version} isn't a runner version`);
  const response = await fetch(`${runnersPath(scope)}/deprecations/${version}`, { headers: githubHeaders(token), signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new GitHubRefused(`GitHub returned ${response.status}`, retryAfterMs(response));
  const body = Deprecation(await response.json());
  if (body instanceof type.errors) throw new Error("GitHub's answer had no end date");
  return body.runtime_deprecates_at;
}
