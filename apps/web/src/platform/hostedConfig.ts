import * as Schema from "effect/Schema";
import { parseUrl } from "../lib/parseUrl.ts";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

// HTTPS, or plain HTTP to a relay on this machine for trying the hosted app locally.
const isRelayUrl = (value: string) => {
  const url = parseUrl(value);
  if (url === undefined) return false;
  const transport = url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname));
  return transport && url.username === "" && url.password === "";
};

// `config.json`, which the deploy writes beside the bundle: the one relay this hosted app signs in
// to, fixed at deploy so nothing in the page can point it at another. `{}` names none, and the app
// only pairs by address. `runnerbox serve` answers `{ "self": true }` for the copy it serves itself,
// which then pairs with the server at its own origin, and has no relay.
export const HostedConfig = Schema.Union([
  Schema.Struct({ relayUrl: Schema.optionalKey(Schema.String.check(Schema.makeFilter(isRelayUrl, { expected: "an https URL" }))) }),
  Schema.Struct({ self: Schema.Literal(true) }),
]);
export type HostedConfig = typeof HostedConfig.Type;

// Anything it doesn't expect, an unknown key included, decodes to nothing.
export const decodeHostedConfig = Schema.decodeUnknownOption(HostedConfig, { onExcessProperty: "error" });
