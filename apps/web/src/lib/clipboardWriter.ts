import type { ClientPlatform } from "@runnerbox/client-runtime";

// How this page puts text on the clipboard. The desktop page isn't a secure context, so it has no
// `navigator.clipboard`, and its bridge writes through main instead. Undefined where neither exists
// (a page served over plain http:// from another machine), which hides the copy buttons.
export function clipboardWriter(platform: Pick<ClientPlatform, "writeClipboard">, clipboard: Clipboard | undefined) {
  return platform.writeClipboard ?? (clipboard ? (text: string) => clipboard.writeText(text) : undefined);
}
