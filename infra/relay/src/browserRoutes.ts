// The routes a person signed in to the hosted web app calls from the page: reading the relay's
// sign-in values, listing and connecting to their environments, and their alert destinations.
// Only these take a browser sign-in or answer a browser page. Linking, link challenges and
// anything a machine or Slack calls never do.
const BROWSER_ROUTES: ReadonlyArray<readonly [method: string, path: RegExp]> = [
  ["GET", /^\/v1\/config$/],
  ["GET", /^\/v1\/environments$/],
  ["POST", /^\/v1\/environments\/[^/]+\/connect$/],
  ["GET", /^\/v1\/environments\/[^/]+\/status$/],
  ["GET", /^\/v1\/alerts\/destinations$/],
  ["POST", /^\/v1\/alerts\/slack\/connect$/],
  ["DELETE", /^\/v1\/alerts\/slack$/],
];

export const isBrowserRoute = (method: string, pathname: string) => BROWSER_ROUTES.some(([allowed, path]) => allowed === method && path.test(pathname));
