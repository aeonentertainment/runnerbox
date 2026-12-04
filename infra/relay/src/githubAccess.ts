import * as Schema from "effect/Schema";
import { type GitHubRequest, readAnswer, repositoryPath } from "./githubApi.ts";
import { Refusal } from "./http.ts";

// What a user's GitHub token proves, asked of GitHub with that token in the request that sent it.
// The relay keeps the answer, never the token.

const Installations = Schema.Struct({
  installations: Schema.Array(
    Schema.Struct({
      id: Schema.Number,
      account: Schema.Struct({ login: Schema.String, id: Schema.Number, type: Schema.String }),
      permissions: Schema.Record(Schema.String, Schema.String),
    }),
  ),
});
const User = Schema.Struct({ id: Schema.Number });
const Repository = Schema.Struct({
  id: Schema.Number,
  full_name: Schema.String,
  private: Schema.Boolean,
  permissions: Schema.optionalKey(Schema.Struct({ push: Schema.Boolean })),
  archived: Schema.optionalKey(Schema.Boolean),
  disabled: Schema.optionalKey(Schema.Boolean),
});

const tokenRefused = (response: Response) => {
  if (response.status === 401) throw new Refusal(401, "github_token_invalid");
};

// The user can run this installation's runners: an admin of its organization, with the App allowed
// to manage self-hosted runners there, or the personal account it's installed on.
export async function installationAdmin(github: GitHubRequest, token: string, installationId: number) {
  // One page: a user with more than 100 installations is refused for those past it.
  const listed = await github("/user/installations?per_page=100", token);
  tokenRefused(listed);
  if (!listed.ok) throw new Refusal(502, "github_unavailable");
  const installation = (await readAnswer(listed, Installations)).installations.find((each) => each.id === installationId);
  if (!installation) throw new Refusal(404, "installation_not_found");
  const { login, id, type } = installation.account;
  if (type === "Organization") {
    // Checked before admin, so an owner who hasn't accepted the permission isn't told they're no admin.
    if (installation.permissions.organization_self_hosted_runners !== "write") throw new Refusal(403, "app_missing_permission");
    // Needs org admin and that permission, exactly what registering a runner needs, without asking for Members.
    const runners = await github(`/orgs/${encodeURIComponent(login)}/actions/runners?per_page=1`, token);
    tokenRefused(runners);
    if (runners.status !== 200) throw new Refusal(403, "not_admin");
    return { account: login, accountType: "Organization" as const };
  }
  const user = await github("/user", token);
  tokenRefused(user);
  if (!user.ok) throw new Refusal(502, "github_unavailable");
  if ((await readAnswer(user, User)).id !== id) throw new Refusal(403, "not_admin");
  return { account: login, accountType: "User" as const };
}

// The repository, if the user can push to it. Seeing it isn't enough: anyone can see a public one.
export async function pushAccess(github: GitHubRequest, token: string, fullName: string) {
  const response = await github(repositoryPath(fullName), token);
  tokenRefused(response);
  // A redirect means a renamed repository, asked for by its old name.
  if (response.status !== 200) return { refused: "repository_not_found" as const };
  const repository = await readAnswer(response, Repository);
  if (repository.permissions?.push !== true) return { refused: "no_push_access" as const };
  return { id: repository.id, fullName: repository.full_name, private: repository.private, readOnly: repository.archived === true || repository.disabled === true };
}
