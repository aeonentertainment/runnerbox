// The helper's whole page, written after T3 Code's macPermissionHelper.html, with no drag. It runs
// no script (JavaScript is off) and loads nothing; closing is a link main reads and refuses.
export const HELPER_CLOSE_URL = "runnerbox-helper://close";

// `icon` is a PNG data URL of the app's own icon, or null. `addable` where the list has a + (macOS 27.2).
export function helperPage(icon: string | null, addable: boolean) {
  const image = icon !== null && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(icon) ? `<img src="${icon}" alt="" />` : "";
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'" />
    <title>runnerbox</title>
    <style>
      * { box-sizing: border-box; }
      html, body { margin: 0; height: 100%; background: transparent; }
      body { font: 500 13px/18px -apple-system, BlinkMacSystemFont, sans-serif; color: #fff; user-select: none; cursor: default; }
      main { display: flex; align-items: center; gap: 10px; height: 100%; padding: 0 10px 0 14px; border-radius: 14px; background: #141414; border: 1px solid rgba(255, 255, 255, 0.14); }
      img { width: 24px; height: 24px; }
      div { flex: 1; }
      p { margin: 0; white-space: nowrap; }
      p + p { font: 400 12px/16px -apple-system, BlinkMacSystemFont, sans-serif; color: rgba(255, 255, 255, 0.6); }
      a { display: grid; place-items: center; width: 24px; height: 24px; border-radius: 6px; color: rgba(255, 255, 255, 0.6); text-decoration: none; font-size: 17px; }
      a:hover { color: #fff; background: rgba(255, 255, 255, 0.1); }
    </style>
  </head>
  <body>
    <main>${image}<div><p>Turn on runnerbox in the list.</p>${addable ? "<p>Not there? Add it with +.</p>" : ""}</div><a href="${HELPER_CLOSE_URL}" aria-label="Close">&#x2715;</a></main>
  </body>
</html>`;
}
