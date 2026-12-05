import { checkOrigin, type OriginProblem, pairingLink } from "@runnerbox/contracts";

// What `runnerbox pair --address --app` prints: a link that opens the hosted web app's pairing form
// filled in (its shape is in `@runnerbox/contracts`). Here are only the flags and what they say.

const explain: Record<OriginProblem, (flag: string) => string> = {
  not_a_url: (flag) => `${flag} must be a full URL, such as https://example.com`,
  not_https: (flag) => `${flag} must be https://, or http:// to 127.0.0.1 or localhost on the machine with the browser`,
  credentials: (flag) => `${flag} can't carry a user name or password`,
  not_an_origin: (flag) =>
    flag === "--app"
      ? "--app is the hosted web app's origin alone, such as https://app.example.com: the app is served at the root of its host, with no path, query or fragment"
      : `${flag} is the server's origin alone, such as https://example.com, with no path, query or fragment`,
};

const origin = (flag: string, value: string) => {
  const checked = checkOrigin(value);
  if ("problem" in checked) throw new Error(explain[checked.problem](flag));
  return checked.origin;
};

// Checks both flags before a code is spent, and gives the app's checked origin with what builds the
// link from a code. `address` is where the browser reaches this server; `app` is where the hosted
// web app is served.
export function pairingLinkFor(input: { readonly address: string | undefined; readonly app: string | undefined }) {
  const { address, app } = input;
  if (address === undefined && app === undefined) return undefined;
  if (address === undefined) throw new Error("--app needs --address: the page can't know where this server is.");
  if (app === undefined) throw new Error("--address goes into a link to the hosted web app, so it needs --app with the app's URL.");
  const server = origin("--address", address);
  const page = origin("--app", app);
  return { app: page, link: (code: string) => pairingLink(page, { address: server, code }) };
}
