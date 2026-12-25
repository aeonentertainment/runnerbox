import { shellQuote } from "../launcher/docker-command.ts";
import type { HostInstall } from "../launcher/launcher-config.ts";
import { installPaths } from "./install-paths.ts";

// A bash function that prints every other install whose jobs run as this one's job user. Each job
// wipes its user's processes and files, so two installs sharing one would kill each other's jobs.
// An install's run-job names its user on a line of its own, which is what this looks for.
export function otherInstallsFunction(config: HostInstall) {
  const { installs, runJob } = installPaths(config);
  const q = shellQuote;
  return `other_installs() {
  local job
  for job in ${q(installs)}/*/run-job; do
    if [ "$job" != ${q(runJob)} ] && grep -qFx -- ${q(jobUserLine(config))} "$job" 2>/dev/null; then
      basename "$(dirname "$job")"
    fi
  done
}`;
}

export const jobUserLine = (config: HostInstall) => `JOB_USER=${shellQuote(config.host.user)}`;

// Held by run-job for as long as a job runs as this account. Root-owned and owner-only, so the job
// user can't open it to hold it.
export const jobUserLock = (config: HostInstall) => `/var/run/runnerbox-user-${config.host.user}.lock`;
