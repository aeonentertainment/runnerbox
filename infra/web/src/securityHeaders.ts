import type { HostInputs } from "./hostInputs.ts";

// Cloudflare Turnstile, the bot check Clerk's sign-in shows. It's the one script and frame from
// another origin, and only Clerk's sign-in loads it.
const TURNSTILE = "https://challenges.cloudflare.com";
// Where Clerk serves profile pictures.
const CLERK_IMAGES = "https://img.clerk.com";

// The page's CSP. The page talks to itself, the relay, Clerk's Frontend API and the tunnel
// hostnames, and to nothing else. clerk-js is bundled rather than loaded from Clerk's CDN, so no
// script comes from the Frontend API. Styles stay inline-capable: the UI and Clerk set them at
// run time. No workers at all, a service worker included, until something in the page needs one.
export function contentSecurityPolicy({ relayUrl, clerkFrontendApi, tunnelDomain }: HostInputs) {
  const directives = {
    "default-src": ["'self'"],
    "script-src": ["'self'", TURNSTILE],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:", CLERK_IMAGES],
    "font-src": ["'self'"],
    "connect-src": ["'self'", relayUrl, `https://${clerkFrontendApi}`, `https://*.${tunnelDomain}`, `wss://*.${tunnelDomain}`],
    "frame-src": [TURNSTILE],
    "worker-src": ["'none'"],
    "object-src": ["'none'"],
    "base-uri": ["'none'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  };
  return Object.entries(directives)
    .map(([name, sources]) => `${name} ${sources.join(" ")}`)
    .join("; ");
}

// Cloudflare's `_headers` file for the site: every response gets the security headers; the page
// and `config.json` are checked again on every load, so a new deploy or relay URL takes effect at
// once; and Vite's hashed assets, whose names change with their content, are kept for a year.
export function headersFile(inputs: HostInputs) {
  const fresh = { "Cache-Control": "no-cache" };
  const rules: ReadonlyArray<readonly [string, Record<string, string>]> = [
    [
      "/*",
      {
        "Content-Security-Policy": contentSecurityPolicy(inputs),
        "Strict-Transport-Security": "max-age=31536000",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        // Clerk's sign-in may open a provider's page in a popup and needs to hear back from it.
        "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), bluetooth=()",
      },
    ],
    ["/", fresh],
    ["/index.html", fresh],
    ["/config.json", fresh],
    ["/assets/*", { "Cache-Control": "public, max-age=31536000, immutable" }],
  ];
  return rules.map(([path, headers]) => [path, ...Object.entries(headers).map(([name, value]) => `  ${name}: ${value}`)].join("\n")).join("\n") + "\n";
}
