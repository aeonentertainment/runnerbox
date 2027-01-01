import type { Announcement } from "@runnerbox/contracts";

// What Settings, Access says while the machine's own mDNS responder answers for its host name plus a
// number it added, and how to get the name back where there's a command for it: restarting Avahi on
// Linux. macOS keeps the name in its Sharing settings. runnerbox never runs either.
export function renamedNotice(view: Announcement): { readonly words: string; readonly command: string | null } | null {
  if (view.renamed === undefined) return null;
  const { name, usual, responder } = view.renamed;
  const reached = view.state === "announcing" ? "The app still finds it." : `Until the name is back, the app reaches it only as ${name}.local.`;
  const words = `This machine is going by ${name}.local. Something on the network, often its own second connection, already had ${usual}.local. ${reached}`;
  return responder === "avahi"
    ? { words: `${words} Restarting Avahi there usually gets ${usual}.local back:`, command: "sudo systemctl restart avahi-daemon" }
    : { words: `${words} Its name can be set back in System Settings, General, Sharing, Local hostname.`, command: null };
}
