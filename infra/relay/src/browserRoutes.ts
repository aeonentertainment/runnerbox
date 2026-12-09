// The routes a person signed in to the hosted web app calls from the page: reading the relay's
// sign-in values, listing whose machines they reach, connecting to them, reading how many links an
// owner holds of its cap, and reading or disconnecting a Slack destination. Only these take a
// browser sign-in or answer a browser page.
// Linking, link challenges, removing a link and anything a machine, Slack or Clerk calls never do. Neither does starting a
// Slack install: its `state` names the owner but not the browser that finishes it, so a script on
// the web origin could finish one in its own workspace and receive the owner's alerts. Connecting
// Slack stays with the desktop app and CLI until a relay-side confirmation page exists.
const BROWSER_ROUTES: ReadonlyArray<readonly [method: string, path: RegExp]> = [
  ["GET", /^\/v1\/config$/],
  ["GET", /^\/v1\/owners$/],
  ["GET", /^\/v1\/environments$/],
  ["GET", /^\/v1\/link-usage$/],
  ["POST", /^\/v1\/environments\/[^/]+\/connect$/],
  ["GET", /^\/v1\/environments\/[^/]+\/status$/],
  ["GET", /^\/v1\/alerts\/destinations$/],
  ["DELETE", /^\/v1\/alerts\/slack$/],
];

export const isBrowserRoute = (method: string, pathname: string) => BROWSER_ROUTES.some(([allowed, path]) => allowed === method && path.test(pathname));
