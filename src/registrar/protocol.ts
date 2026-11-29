import { join } from "node:path";
import { type } from "arktype";

// What `up` asks `runnerbox serve` over the registrar socket when its install registers runners
// through the GitHub App: one JSON line per connection, answered with one JSON line. Only org
// scopes: a repository's runners would need the App to hold Administration on it.

const Org = "/^[A-Za-z0-9-]{1,39}$/";
const Label = "/^[\\w.-]{1,100}$/";

export const RegistrarRequest = type({ "+": "reject", op: "'mint'", org: Org, runnerName: "/^[\\w.-]{1,64}$/", label: Label, allowPublicRepos: "boolean" })
  .or({ "+": "reject", op: "'remove'", org: Org, runnerId: "number.integer > 0" })
  .or({ "+": "reject", op: "'busy'", org: Org, runnerIds: type("number.integer > 0").array().atMostLength(256) });
export type RegistrarRequest = typeof RegistrarRequest.infer;

export const RegistrarAnswer = type({ ok: "true", runnerId: "number", jitConfig: "string" })
  .or({ ok: "true", removed: "true" })
  .or({ ok: "true", busy: "boolean" })
  .or({ ok: "false", error: "string" });
export type RegistrarAnswer = typeof RegistrarAnswer.infer;

// `<state>/.server/registrar/serve.sock`. The directory is the owner's alone; `serve` makes it and
// `up` checks it before connecting, so another user can't stand in for either.
export const registrarSocketPath = (stateDir: string) => join(stateDir, ".server", "registrar", "serve.sock");
