import * as Schema from "effect/Schema";
import { Owner } from "./connectOwner.ts";

// What the machine's owner lets Connect sessions do on this link, whatever the relay says.
// `membersOnly` caps every Connect session at a member's scopes, whatever role the relay names.
// `githubAccounts` are the GitHub accounts, organizations or users, whose repositories a Connect
// admin may turn reviews on for. Both are given per link and start off and empty.

// A GitHub login as GitHub allows one: letters, digits and hyphens.
export const GitHubLogin = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9-]{1,39}$/));
export const ConnectPolicy = Schema.Struct({ membersOnly: Schema.Boolean, githubAccounts: Schema.Array(GitHubLogin).check(Schema.isMaxLength(100)) });
export type ConnectPolicy = typeof ConnectPolicy.Type;

// `relayUrl` and `owner` are null when the machine isn't linked. `unlinkedByRelayAt` is when the
// relay removed the link without the machine, such as an organization's admin removing it there:
// the machine then keeps its files for the owner to look at, serves no Connect session, and the
// bounds read as members-only. A server older than it leaves it out.
export const ConnectPolicyView = Schema.Struct({ relayUrl: Schema.NullOr(Schema.String), owner: Schema.NullOr(Owner), ...ConnectPolicy.fields, unlinkedByRelayAt: Schema.optionalKey(Schema.String) });
export type ConnectPolicyView = typeof ConnectPolicyView.Type;

export class ConnectPolicyError extends Schema.TaggedError<ConnectPolicyError>()("ConnectPolicyError", {
  reason: Schema.Literals(["not_linked", "unreadable"]),
}) {
  override get message() {
    return this.reason === "not_linked" ? "This machine isn't linked to a Connect relay." : "Couldn't read or write the Connect link on the server.";
  }
}
