import { join } from "node:path";
import { type } from "arktype";
import { REPO_NAME } from "../github/github-client.ts";

// What `up` asks `runnerbox serve` over the registrar socket: one JSON line per connection,
// answered with one JSON line. Registering goes through the GitHub App, for org scopes only, since
// a repository's runners would need the App to hold Administration on it. `demand` asks how many
// jobs GitHub has queued for each kind of an install with a pool, and `runner-end` when GitHub stops
// sending jobs to a runner version.

const Org = "/^[A-Za-z0-9-]{1,39}$/";
const Label = "/^[\\w.-]{1,100}$/";
// A GitHub Actions runner version, digits and dots.
export const RunnerVersion = type("/^\\d+(?:\\.\\d+){1,3}$/");

// One kind's jobs: its label, in its org or repository.
const DemandWant = type({ "+": "reject", label: Label, org: Org }).or({ "+": "reject", label: Label, repo: type(REPO_NAME) });
export type DemandWant = typeof DemandWant.infer;

export const RegistrarRequest = type({ "+": "reject", op: "'mint'", org: Org, runnerName: "/^[\\w.-]{1,64}$/", label: Label, allowPublicRepos: "boolean" })
  .or({ "+": "reject", op: "'remove'", org: Org, runnerId: "number.integer > 0" })
  .or({ "+": "reject", op: "'busy'", org: Org, runnerIds: type("number.integer > 0").array().atMostLength(256) })
  .or({ "+": "reject", op: "'remove-dead'", org: Org, prefix: "/^[\\w.-]{1,64}$/", before: "number.integer > 0" })
  .or({ "+": "reject", op: "'demand'", wants: DemandWant.array().atLeastLength(1).atMostLength(64) })
  // When GitHub stops sending jobs to runners of a version in the org. An older `serve` refuses it.
  .or({ "+": "reject", op: "'runner-end'", org: Org, version: RunnerVersion });
export type RegistrarRequest = typeof RegistrarRequest.infer;

export const RegistrarAnswer = type({ ok: "true", runnerId: "number", jitConfig: "string" })
  .or({ ok: "true", removed: "true" })
  // A runner GitHub kept because it's running a job, or no longer has. An older `up` reads this as
  // a failure, which it took as busy anyway.
  .or({ ok: "true", removed: "false", because: "'busy' | 'gone'" })
  .or({ ok: "true", busy: "boolean" })
  .or({ ok: "true", dead: type("string").array() })
  // A date, or null when GitHub has set none.
  .or({ ok: "true", endsAt: "string | null" })
  // How many jobs wait for each want, in order, or null when `serve` doesn't know, as before its
  // first look at GitHub.
  .or({ ok: "true", waiting: type("number.integer >= 0").array().or("null") })
  // `retryAfterMs` is how long GitHub asked callers to wait, when it did. An older `up` ignores it.
  .or({ ok: "false", error: "string", "retryAfterMs?": "number.integer >= 0" });
export type RegistrarAnswer = typeof RegistrarAnswer.infer;

// `<state>/.server/registrar/serve.sock`. The directory is the owner's alone; `serve` makes it and
// `up` checks it before connecting, so another user can't stand in for either.
export const registrarSocketPath = (stateDir: string) => join(stateDir, ".server", "registrar", "serve.sock");
