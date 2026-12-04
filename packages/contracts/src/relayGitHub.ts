import * as Schema from "effect/Schema";

// What the relay and a linked environment send each other about the GitHub App the relay serves:
// what the relay offers, and the parts its GitHub routes share. Each route's own messages are in
// the files beside this one.

// The `typ` header of each signed message, so a token made for one step can't stand in for another.
export const RELAY_GITHUB_TYP = {
  subscribe: "rbx-github-subscribe+jwt",
  event: "rbx-github-event+jwt",
  pass: "rbx-github-pass+jwt",
} as const;

// What `/v1/config` adds when the relay's operator set up a GitHub App. A server uses it only when
// `slug` is the App it signs in through, so a fork with its own App never asks this relay.
export const RelayGitHubApp = Schema.Struct({
  slug: Schema.String,
  // Whether the relay takes event subscriptions.
  events: Schema.Boolean,
  // Whether the relay holds the App's key and hands out bot passes.
  pass: Schema.Boolean,
});
export type RelayGitHubApp = typeof RelayGitHubApp.Type;
export const RelayGitHubDiscovery = Schema.Struct({ githubApp: Schema.optionalKey(RelayGitHubApp) });

// Whether the owner lets the relay this machine is linked to check the machine's GitHub access. A
// check sends the relay the signed-in user's GitHub token, so the relay can deliver the App's
// events and, later, hand out bot passes. Off until the owner turns it on, and given per link:
// unlinking or linking again turns it off. `relayUrl` is null when the machine isn't linked.
export const RelayGitHubAccess = Schema.Struct({ relayUrl: Schema.NullOr(Schema.String), allowed: Schema.Boolean });
export type RelayGitHubAccess = typeof RelayGitHubAccess.Type;

export class RelayGitHubAccessError extends Schema.TaggedError<RelayGitHubAccessError>()("RelayGitHubAccessError", {
  reason: Schema.Literals(["not_linked", "unreadable"]),
}) {
  override get message() {
    return this.reason === "not_linked" ? "This machine isn't linked to a Connect relay." : "Couldn't read or write the Connect link on the server.";
  }
}

// `owner/name`, as GitHub spells a repository. A name of `.` or `..` is refused, so it can't move
// the path of a request made with it.
export const GitHubRepositoryName = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9-]{1,39}\/(?!\.\.?$)[\w.-]{1,100}$/));

// A GitHub token, sent so the relay can check access at GitHub in that one request. A server sends
// its user token for the App, but the relay can't tell which App or user issued a token, so any
// token that passes the check is accepted. The relay never keeps or logs it, and sends it only to
// api.github.com.
export const GitHubUserToken = Schema.String.check(Schema.isPattern(/^[\x21-\x7e]{1,1024}$/));

export const RelayRegisteredClaims = {
  iss: Schema.String,
  aud: Schema.String,
  sub: Schema.String,
  jti: Schema.String,
  iat: Schema.Number,
  exp: Schema.Number,
};
