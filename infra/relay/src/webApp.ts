// The hosted web app, if the relay's operator runs one. A person signs in with Clerk in the page
// and the page sends a session token made from `jwtTemplate`, whose `aud` is this relay's issuer.
// Clerk sets that token's `azp` to the page's origin, so `origins` names the pages allowed.
export type WebAppConfig = {
  // Public: the page needs it to load Clerk.
  publishableKey: string;
  jwtTemplate: string;
  origins: ReadonlyArray<string>;
};

// Origins from a comma or space separated binding, each reduced to its exact origin, so a
// trailing slash still matches Clerk's `azp`. Anything that isn't an http(s) URL is dropped.
export function webAppOrigins(value: string) {
  return value
    .split(/[\s,]+/)
    .filter(Boolean)
    .flatMap((entry) => {
      const url = URL.parse(entry);
      return url && (url.protocol === "https:" || url.protocol === "http:") ? [url.origin] : [];
    });
}
