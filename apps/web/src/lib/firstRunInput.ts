import { isSshHost } from "@runnerbox/client-runtime";
import { checkOrigin, pairableAddress, readPairingLink } from "@runnerbox/contracts";
import { parseUrl } from "./parseUrl.ts";

// What the first-run field takes the text in it for. `ssh` pairs over SSH with `host` as ssh's
// destination; `address` asks for the code next; `code` pairs with the server on this machine;
// `link` holds both from a pairing link. `not-code` is shaped like a pairing code but isn't one, and
// is never handed to ssh. Where a code, or something shaped like one, could honestly be a host name
// too, `orHost` is that host, for the page to offer in one press.
export type FirstRunInput =
  | { readonly kind: "empty" }
  | { readonly kind: "ssh"; readonly host: string; readonly name: string; readonly sshPort: number | null }
  | { readonly kind: "address"; readonly address: string; readonly host: string }
  | { readonly kind: "code"; readonly code: string; readonly orHost: string | null }
  | { readonly kind: "not-code"; readonly why: string; readonly orHost: string | null }
  | { readonly kind: "link"; readonly address: string; readonly host: string; readonly code: string }
  | { readonly kind: "unknown"; readonly why: string };

// What the platform can do with each. `ssh`: the desktop app runs ssh. `thisMachine`: a code alone
// pairs with the server on 127.0.0.1, which the hosted page doesn't offer. `hosted`: the hosted
// page's rule on which addresses it can reach.
export type InputRules = { readonly ssh: boolean; readonly thisMachine: boolean; readonly hosted: boolean };

// The characters a code is printed in, grouped by fives; the server ignores case and grouping.
const CODE_LENGTH = 20;

// A pairing code as the server prints it, from one typed with any case, spaces or dashes; null for
// anything else.
export function readCode(text: string): string | null {
  const trimmed = text.trim();
  if (!/^[A-Za-z0-9 -]+$/.test(trimmed)) return null;
  const symbols = trimmed.replace(/[ -]/g, "").toUpperCase();
  return symbols.length === CODE_LENGTH ? symbols.match(/.{5}/g)!.join("-") : null;
}

// Shaped like a pairing code, whether or not it is one: three to five groups of four to six letters
// or digits split by dashes, spaces or underscores, or one run of them, 16 to 24 in all, with any
// punctuation a copied sentence left after it. Null for anything else.
function codeShape(text: string) {
  const tail = /[.,;:!?'")\]]+$/.exec(text)?.[0] ?? "";
  const body = text.slice(0, text.length - tail.length);
  const grouped = /^[A-Za-z0-9]{4,6}(?:[ _-]+[A-Za-z0-9]{4,6}){2,4}$/.test(body);
  const symbols = body.replace(/[ _-]/g, "");
  if (!(grouped || /^[A-Za-z0-9]+$/.test(body)) || symbols.length < 16 || symbols.length > 24) return null;
  return { body, tail, grouped, symbols };
}

// Something shaped like a code: a code, or what's wrong with it. One run of letters and digits could
// also be a host's name, so where ssh could take it, that reading is offered too.
function readCodeShaped(shape: NonNullable<ReturnType<typeof codeShape>>, rules: InputRules): FirstRunInput {
  const orHost = rules.ssh && !shape.grouped && shape.tail === "" && isSshHost(shape.body) ? shape.body : null;
  if (shape.tail !== "") return { kind: "not-code", why: `Looks like a pairing code with "${shape.tail}" after it. Take that off.`, orHost };
  if (shape.body.includes("_")) return { kind: "not-code", why: "Looks like a pairing code, but a code has dashes, not underscores.", orHost };
  if (shape.symbols.length !== CODE_LENGTH) {
    return { kind: "not-code", why: `Looks like a pairing code, but it has ${shape.symbols.length} letters and digits, and a code has ${CODE_LENGTH}.`, orHost };
  }
  if (!rules.thisMachine) return { kind: "unknown", why: "A code pairs with the server that printed it. Type that server's address first." };
  return { kind: "code", code: shape.symbols.toUpperCase().match(/.{5}/g)!.join("-"), orHost };
}

// Why a pairing link can't be used, from which half of it is wrong.
const linkProblem = (hash: string) =>
  pairableAddress(new URLSearchParams(hash.slice(1)).get("address") ?? "") === null
    ? "This pairing link's server address isn't one the app pairs with: https://, or http:// to 127.0.0.1 or localhost, with nothing after the host."
    : "This pairing link's code isn't one runnerbox pair prints.";

const PORT = /^\d{1,5}$/;
const asPort = (text: string) => (PORT.test(text) && Number(text) >= 1 && Number(text) <= 65535 ? Number(text) : null);

// `[user@]host[:port]`, with an IPv6 host bare or in brackets. ssh takes no `:port` in its
// destination, so the port comes out to go with `-p`.
function readSshHost(text: string): FirstRunInput | null {
  const at = text.lastIndexOf("@");
  const user = at === -1 ? "" : text.slice(0, at + 1);
  const rest = text.slice(at + 1);
  const bracketed = /^\[([^\]]+)\](?::(.*))?$/.exec(rest);
  const colons = rest.split(":").length - 1;
  // One colon is a port; more is an IPv6 address with none.
  const [name, port] = bracketed ? [bracketed[1]!, bracketed[2]] : colons === 1 ? rest.split(":") : [rest, undefined];
  if (!name) return null;
  const sshPort = port === undefined ? null : asPort(port);
  if (port === "") return { kind: "unknown", why: "Put the SSH port after the colon, or leave the colon off." };
  if (port !== undefined && sshPort === null) return { kind: "unknown", why: `${port} isn't a port. Ports are 1 to 65535.` };
  const host = `${user}${name}`;
  return isSshHost(host) ? { kind: "ssh", host, name, sshPort } : null;
}

// What the field says it takes, on this platform.
export const accepted = (rules: InputRules) =>
  rules.hosted
    ? "Type the server's address, starting with https://."
    : rules.ssh
      ? "Type an SSH host, an address starting with https://, or a pairing code."
      : "Type an address starting with https://, or a pairing code.";

// Decides what the text is, before anything is contacted. A scheme makes it an address or a
// pairing link; twenty letters and digits, grouped or not, a code; a bare name, an SSH host.
export function readFirstRunInput(text: string, rules: InputRules): FirstRunInput {
  const trimmed = text.trim();
  if (trimmed === "") return { kind: "empty" };
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    const url = parseUrl(trimmed);
    if (url === undefined || (url.protocol !== "https:" && url.protocol !== "http:")) return { kind: "unknown", why: accepted(rules) };
    // A link `runnerbox pair --app` printed, wherever the app it names is served from. One that
    // can't be used is refused as a link, never read as the address of the app's own host.
    if (url.pathname.endsWith("/pair") && /(^|&)(address|code)=/.test(url.hash.slice(1))) {
      const link = readPairingLink(trimmed, url.pathname.slice(0, -"pair".length));
      if (link === null) return { kind: "unknown", why: linkProblem(url.hash) };
      return { kind: "link", address: link.address, host: parseUrl(link.address)!.host, code: link.code };
    }
    // The hosted page reaches only what its CSP lists, so it takes an origin alone, as before.
    if (rules.hosted && "problem" in checkOrigin(trimmed)) {
      return { kind: "unknown", why: "Use the server's address alone: https://, or http:// to 127.0.0.1 or localhost on this machine, with nothing after the host." };
    }
    // Elsewhere a path is dropped: the server answers at its origin whatever follows.
    return { kind: "address", address: url.origin, host: url.host };
  }
  const shape = codeShape(trimmed);
  if (shape !== null) return readCodeShaped(shape, rules);
  if (rules.ssh && !/\s/.test(trimmed)) return readSshHost(trimmed) ?? { kind: "unknown", why: accepted(rules) };
  return { kind: "unknown", why: accepted(rules) };
}

// What an SSH pairing will do, naming the port it will really use.
export const sshHint = (name: string, sshPort: number | null) => `SSH host${sshPort === null ? "" : `, port ${sshPort}`}. The app asks ${name} for a pairing code.`;

// The line under the field: what the app will do with it, before anything happens.
export function inputHint(input: FirstRunInput): string | null {
  switch (input.kind) {
    case "empty":
      return null;
    case "ssh":
      return sshHint(input.name, input.sshPort);
    case "address":
      return `Address. Next, the pairing code ${input.host} printed.`;
    case "code":
      return "Pairing code. The app pairs with the server on this machine.";
    case "link":
      return "Pairing link. Press Enter to pair with";
    case "not-code":
    case "unknown":
      return input.why;
  }
}
