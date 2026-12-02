import { fixFor } from "./fixes.ts";
import type { Probe } from "./probe.ts";
import { ok, type SetupCheck, type SetupStep } from "./setup-check.ts";

// Runnerbox itself on this machine. `serve` from a checkout reports no real version and can't
// update itself, so the app calls it older than it is and has nothing to update it to.
export async function runnerboxStep(probe: Probe): Promise<SetupStep> {
  return { id: "runnerbox", title: "Runnerbox", checks: [await serveRelease(probe)] };
}

async function serveRelease(probe: Probe): Promise<SetupCheck> {
  const title = "runnerbox serve runs a release that updates itself";
  const { code, stdout } = await probe.run("systemctl", ["--user", "show", "runnerbox-serve.service", "-p", "LoadState", "-p", "ExecStart"]);
  if (code === 127 || !/^LoadState=loaded$/m.test(stdout)) return { id: "serve-release", title, verdict: "skipped", detail: "runnerbox serve isn't installed as a user service here." };
  if (/argv\[\]=[^;]*\bsrc\/main\.ts\b/.test(stdout)) {
    return { id: "serve-release", title, verdict: "fixable", detail: "It runs from a checkout, so the app can't tell its version or update it.", fix: fixFor("serve-from-release") };
  }
  return ok("serve-release", title);
}
