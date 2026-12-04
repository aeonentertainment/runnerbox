import { ORGANIZATIONS_HEADER } from "@runnerbox/contracts";
import { isBrowserRoute } from "./browserRoutes.ts";

// CORS for the hosted web app. Only an exact origin from the operator's list is echoed, only on the
// routes the app calls, and never with credentials: the page sends a bearer token, not a cookie.
// Machine routes, Slack's callback and events, and the GitHub routes answer with no CORS at all,
// so a browser page can't read what they return.
const ALLOW_METHODS = "GET, POST, DELETE";
const ALLOW_HEADERS = "authorization, content-type";
const PREFLIGHT_MAX_AGE_SECONDS = "600";

export function corsFor(origins: ReadonlyArray<string>) {
  const allowed = new Set(origins);
  const allowedOrigin = (request: Request) => {
    const origin = request.headers.get("origin");
    return origin !== null && allowed.has(origin) ? origin : null;
  };
  const withHeaders = (response: Response, set: Record<string, string>) => {
    const headers = new Headers(response.headers);
    for (const [name, value] of Object.entries(set)) headers.set(name, value);
    // Every answer on these routes depends on the Origin, matched or not.
    headers.append("vary", "Origin");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  };

  return {
    // Answers a preflight for a route a browser may call, or returns null to route as usual.
    preflight(request: Request) {
      const method = request.headers.get("access-control-request-method");
      if (request.method !== "OPTIONS" || method === null || !isBrowserRoute(method, new URL(request.url).pathname)) return null;
      const origin = allowedOrigin(request);
      return withHeaders(
        new Response(null, { status: 204 }),
        origin
          ? { "access-control-allow-origin": origin, "access-control-allow-methods": ALLOW_METHODS, "access-control-allow-headers": ALLOW_HEADERS, "access-control-max-age": PREFLIGHT_MAX_AGE_SECONDS }
          : {},
      );
    },

    // Lets an allowed origin read the answer to a route a browser may call; leaves others untouched.
    answer(request: Request, response: Response) {
      if (!isBrowserRoute(request.method, new URL(request.url).pathname)) return response;
      const origin = allowedOrigin(request);
      if (!origin) return withHeaders(response, {});
      // The page may read that organizations were left out of a list.
      const expose = response.headers.has(ORGANIZATIONS_HEADER) ? { "access-control-expose-headers": ORGANIZATIONS_HEADER } : {};
      return withHeaders(response, { "access-control-allow-origin": origin, ...expose });
    },
  };
}
