// The bundle's index.html carries the desktop app's policy in a `<meta>` tag, and a browser enforces
// it beside the header, so a hosted page gets what both allow. That tag lets in nothing of Clerk's,
// so with a relay the site's copy of index.html says the header's own policy instead. A
// pairing-only site keeps the page as built.
const META = /<meta http-equiv="Content-Security-Policy" content="[^"]*" \/>/g;

export function withPagePolicy(html: string, policy: string) {
  const tags = html.match(META)?.length ?? 0;
  if (tags !== 1) throw new Error(`index.html holds ${tags} Content-Security-Policy meta tags where the bundle has one; this isn't a bundle prepare knows.`);
  return html.replace(META, `<meta http-equiv="Content-Security-Policy" content="${policy}" />`);
}
