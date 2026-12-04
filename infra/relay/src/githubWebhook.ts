import type { GitHubEvent } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import type { GitHubSubscriptionKind } from "./store.ts";

// A webhook delivery from the GitHub App: its body read up to a cap, its signature checked over
// those exact bytes, and the event cut down to the few fields an environment is sent.

export const MAX_BODY_BYTES = 1_048_576;

// The body, or null past the cap. Read in chunks, so a sender that lies about its length can't make
// the relay hold more.
export async function readCapped(request: Request) {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return null;
  if (!request.body) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = request.body.getReader();
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    total += read.value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(read.value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

// `X-Hub-Signature-256` is HMAC-SHA256 of the body under the webhook secret. Web Crypto's verify
// compares in constant time.
export async function signedByGitHub(secret: string, body: Uint8Array<ArrayBuffer>, header: string | null) {
  const hex = /^sha256=([0-9a-f]{64})$/.exec(header ?? "")?.[1];
  if (!hex) return false;
  const given = Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, given, body);
}

const Installation = Schema.Struct({ id: Schema.Int });
const Repository = Schema.Struct({ id: Schema.Int, full_name: Schema.String, private: Schema.Boolean, owner: Schema.Struct({ login: Schema.String }) });

const WorkflowJob = Schema.Struct({
  action: Schema.Literals(["queued", "in_progress", "completed"]),
  installation: Installation,
  repository: Repository,
  workflow_job: Schema.Struct({
    id: Schema.Int,
    run_id: Schema.Int,
    labels: Schema.Array(Schema.String),
    runner_name: Schema.NullOr(Schema.String),
    created_at: Schema.String,
    started_at: Schema.NullOr(Schema.String),
    completed_at: Schema.NullOr(Schema.String),
  }),
});
const decodeWorkflowJob = Schema.decodeUnknownOption(Schema.fromJsonString(WorkflowJob));

const PullRequest = Schema.Struct({
  action: Schema.Literals(["opened", "reopened", "synchronize", "ready_for_review", "closed"]),
  number: Schema.Int,
  installation: Installation,
  repository: Repository,
  pull_request: Schema.Struct({
    draft: Schema.Boolean,
    user: Schema.Struct({ login: Schema.String }),
    // `repo` is null once the fork it came from is deleted.
    head: Schema.Struct({ sha: Schema.String, repo: Schema.NullOr(Schema.Struct({ id: Schema.Int })) }),
    base: Schema.Struct({ ref: Schema.String }),
  }),
});
const decodePullRequest = Schema.decodeUnknownOption(Schema.fromJsonString(PullRequest));

// Who an event is for: an installation's runner subscribers, or a repository's pull request ones.
export type Routed = { kind: GitHubSubscriptionKind; target: number; event: GitHubEvent };

// The event an environment is sent, or null for any event or action the relay doesn't forward.
export function routedEvent(name: string | null, body: string): Routed | null {
  if (name === "workflow_job") {
    const decoded = decodeWorkflowJob(body);
    if (decoded._tag === "None") return null;
    const { action, installation, repository, workflow_job: job } = decoded.value;
    return {
      kind: "runners",
      target: installation.id,
      event: {
        _tag: "workflowJob",
        installationId: installation.id,
        account: repository.owner.login,
        repository: repository.full_name,
        private: repository.private,
        action,
        job: { id: job.id, runId: job.run_id, labels: job.labels, runnerName: job.runner_name, createdAt: job.created_at, startedAt: job.started_at, completedAt: job.completed_at },
      },
    };
  }
  if (name === "pull_request") {
    const decoded = decodePullRequest(body);
    if (decoded._tag === "None") return null;
    const { action, number, installation, repository, pull_request: pull } = decoded.value;
    return {
      kind: "pull_requests",
      target: repository.id,
      event: {
        _tag: "pullRequest",
        installationId: installation.id,
        repository: repository.full_name,
        private: repository.private,
        action,
        number,
        headSha: pull.head.sha,
        baseRef: pull.base.ref,
        draft: pull.draft,
        author: pull.user.login,
        headIsFork: pull.head.repo?.id !== repository.id,
      },
    };
  }
  return null;
}
