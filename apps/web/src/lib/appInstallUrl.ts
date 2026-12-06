import type { GitHubAppName } from "@runnerbox/contracts";

// Where a person adds the App to more repositories on GitHub.
export const appInstallUrl = (app: GitHubAppName) => `https://github.com/apps/${encodeURIComponent(app.slug)}/installations/new`;
