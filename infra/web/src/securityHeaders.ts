import type { HostInputs } from "./hostInputs.ts";

// Cloudflare Turnstile, the bot check Clerk's sign-in shows.
const TURNSTILE = "https://challenges.cloudflare.com";
// Clerk's fraud and bot protection, a script and frames from these hosts, as Clerk's CSP guide lists.
// It also connects to them on ports other than 443, which `https:` in connect-src already allows.
const CLERK_PROTECT = "https://*.protect.clerk.com";
// Stripe.js, which Clerk Billing's checkout loads when it opens, and the frames it starts: card
// fields on js.stripe.com or its subdomains, and 3-D Secure on hooks.stripe.com. The hosts are
// Stripe's documented Stripe.js set; its API, api.stripe.com, is among the HTTPS hosts already reached.
const STRIPE_JS = ["https://js.stripe.com", "https://*.js.stripe.com"];
const STRIPE_FRAMES = [...STRIPE_JS, "https://hooks.stripe.com"];
// Where Clerk serves profile pictures.
const CLERK_IMAGES = "https://img.clerk.com";

// The page pairs with servers at addresses people type, so besides itself it may connect to any
// HTTPS or WSS host, the relay, Clerk's Frontend API and the tunnel hostnames among them, and to
// this machine's loopback, which browsers may allow from an HTTPS page. That gives up keeping a
// script injected into the page from sending what it reads to a host of its choosing; what the
// page holds is worth little elsewhere instead, its tokens bound to keys no script can export.
const PAIRED_SERVERS = ["https:", "wss:", "http://127.0.0.1:*", "ws://127.0.0.1:*", "http://localhost:*", "ws://localhost:*"];

// The page's CSP. Clerk's needs come in only with a relay to sign in to: clerk-js and its UI are
// bundled rather than loaded from Clerk's CDN, so its outside scripts and frames are Turnstile,
// Clerk's protection and Stripe, and its Frontend API is among the HTTPS hosts the page already reaches. Clerk keeps its session
// timers in a worker it makes from a blob, so they still fire in a background tab; that worker is
// the only one allowed, and only with a relay. Styles stay inline-capable: the UI and Clerk set
// them at run time.
function directives({ relayUrl }: HostInputs) {
  const signIn = relayUrl !== undefined;
  return {
    "default-src": ["'self'"],
    "script-src": ["'self'", ...(signIn ? [TURNSTILE, CLERK_PROTECT, ...STRIPE_JS] : [])],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:", ...(signIn ? [CLERK_IMAGES] : [])],
    "font-src": ["'self'"],
    "connect-src": ["'self'", ...PAIRED_SERVERS],
    "frame-src": signIn ? [TURNSTILE, CLERK_PROTECT, ...STRIPE_FRAMES] : ["'none'"],
    "worker-src": signIn ? ["blob:"] : ["'none'"],
    "object-src": ["'none'"],
    "base-uri": ["'none'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  };
}

const policyOf = (entries: ReadonlyArray<[string, ReadonlyArray<string>]>) => entries.map(([name, sources]) => `${name} ${sources.join(" ")}`).join("; ");

export const contentSecurityPolicy = (inputs: HostInputs) => policyOf(Object.entries(directives(inputs)));

// The same policy for the page's `<meta>` tag, where browsers ignore `frame-ancestors` and say so.
export const metaContentSecurityPolicy = (inputs: HostInputs) => policyOf(Object.entries(directives(inputs)).filter(([name]) => name !== "frame-ancestors"));

// Cloudflare's `_headers` file for the site. Every response gets the security headers and is
// checked again on every load, so a new deploy or relay URL takes effect at once, and `no-transform`
// keeps the edge from rewriting the page, as Cloudflare's Web Analytics does to add a script the CSP
// then blocks. Rules match the requested path, so this reaches the single-page fallback's deep links.
// Vite's hashed assets, whose names change with their content, are kept for a year instead:
// Cloudflare appends a header a second matching rule sets, so that rule detaches the first one.
export function headersFile(inputs: HostInputs) {
  const rules: ReadonlyArray<{ path: string; detach?: ReadonlyArray<string>; headers: Record<string, string> }> = [
    {
      path: "/*",
      headers: {
        "Content-Security-Policy": contentSecurityPolicy(inputs),
        "Strict-Transport-Security": "max-age=31536000",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        // With a relay, Clerk's sign-in may open a provider's page in a popup and hear back from it.
        "Cross-Origin-Opener-Policy": inputs.relayUrl === undefined ? "same-origin" : "same-origin-allow-popups",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), bluetooth=()",
        "Cache-Control": "no-cache, no-transform",
      },
    },
    { path: "/assets/*", detach: ["Cache-Control"], headers: { "Cache-Control": "public, max-age=31536000, immutable" } },
  ];
  return rules
    .map(({ path, detach = [], headers }) => [path, ...detach.map((name) => `  ! ${name}`), ...Object.entries(headers).map(([name, value]) => `  ${name}: ${value}`)].join("\n"))
    .join("\n") + "\n";
}
