// The GitHub App a relay serves, as its operator set it up. Each part turns on its own routes, and
// without it they answer 404. See docs/relay-github.md.
export type GitHubAppConfig = {
  // Where the App is installed from, github.com/apps/<slug>. Clients compare it with their own App.
  slug: string;
  // Checks that a webhook delivery came from GitHub. Unset: no events or subscriptions.
  webhookSecret: string | undefined;
  // Signs as the App to mint bot passes. `privateKey` is PKCS#8 PEM. Unset: no passes.
  app: { clientId: string; privateKey: string } | undefined;
};
