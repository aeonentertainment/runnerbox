// A relay's address as a plain https origin, `https://host[:port]`, or null when it's anything
// else: another scheme, a user or password, or a path, query or fragment. A trailing slash is fine.
export function relayOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    const plain = url.protocol === "https:" && url.username === "" && url.password === "" && url.pathname === "/" && url.search === "" && url.hash === "";
    return plain ? url.origin : null;
  } catch {
    return null;
  }
}
