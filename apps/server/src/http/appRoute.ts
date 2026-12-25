import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as WebApp from "../web/WebApp.ts";
import { onThisMachine } from "./webPageOrigin.ts";

// The web app at `/`, on the listener apps use. Credentials are bearer tokens the page keeps in its
// own origin's storage, never cookies, so serving it gives no other page anything to ride on. It's
// answered only to a request whose Host is this machine's loopback, so a name an attacker points at
// 127.0.0.1 (DNS rebinding) gets no page under its own origin, and only from memory, by exact name,
// so no path reaches the disk. `config.json` tells the page it was served by its own server.

// The page may load only its own files and talk only to the server that served it.
export const APP_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json",
  svg: "image/svg+xml",
  png: "image/png",
  ico: "image/x-icon",
  woff2: "font/woff2",
  woff: "font/woff",
  ttf: "font/ttf",
  wasm: "application/wasm",
  txt: "text/plain; charset=utf-8",
};
const typeOf = (path: string) => TYPES[path.slice(path.lastIndexOf(".") + 1)] ?? "application/octet-stream";

const SHARED = { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cross-origin-resource-policy": "same-origin" };
const PAGE = { ...SHARED, "content-security-policy": APP_POLICY, "x-frame-options": "DENY", "cross-origin-opener-policy": "same-origin", "cache-control": "no-cache" };
// Vite names everything under assets/ by its content's hash, so a name never changes what it holds.
const HASHED = { ...SHARED, "cache-control": "public, max-age=31536000, immutable" };

const refuse = (status: number, line: string) => HttpServerResponse.text(line, { status, headers: { ...SHARED, "cache-control": "no-store" } });

// What a GET for `pathname` answers from `files`: a file by its exact name, the page for any path
// without a file extension (the app's own routes), or nothing.
export function appResponse(files: ReadonlyMap<string, Uint8Array>, pathname: string) {
  // The server's own paths answer for themselves; one they don't have is no app route.
  if (pathname.startsWith("/api/") || pathname.startsWith("/.well-known/")) return refuse(404, "Not found.");
  if (pathname === "/config.json") return HttpServerResponse.jsonUnsafe({ self: true }, { headers: { ...SHARED, "cache-control": "no-store" } });
  const name = pathname.slice(1);
  const file = files.get(name);
  if (file !== undefined && name !== "index.html") return HttpServerResponse.uint8Array(file, { contentType: typeOf(name), headers: name.startsWith("assets/") ? HASHED : { ...SHARED, "cache-control": "no-cache" } });
  const page = files.get("index.html");
  if (page === undefined || /\.[^/]*$/.test(name)) return refuse(404, "Not found.");
  return HttpServerResponse.uint8Array(page, { contentType: TYPES.html, headers: PAGE });
}

const app = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const host = URL.parse(`http://${request.headers.host ?? ""}`)?.hostname ?? "";
  if (!onThisMachine(host)) return refuse(421, "runnerbox serves its app only at this machine's loopback address, such as http://127.0.0.1:4517.");
  const files = yield* (yield* WebApp.WebApp).files;
  if (files === null) return refuse(404, "This runnerbox has no app built in. From a checkout, build it with: pnpm --filter @runnerbox/web build");
  return appResponse(files, URL.parse(request.url, "http://x")?.pathname ?? "/");
});

export const layer = Layer.mergeAll(HttpRouter.add("GET", "/", app), HttpRouter.add("GET", "/*", app));
