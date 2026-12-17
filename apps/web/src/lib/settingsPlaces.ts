import { RPC_METHODS } from "@runnerbox/contracts";
import { Bell, BellRing, BookMarked, Eye, FolderGit2, GitBranch, GitPullRequest, Info, KeyRound, Palette, Plug, ShieldCheck, SlidersHorizontal } from "lucide-react";

// Settings' sections in order. Repositories and Review rules keep the addresses they had as pages of
// their own, so links to one repository still work. A group with no label is set apart by space alone.
// `reads` is the method a section's page can't do without: a session that may not call it isn't
// shown the section.
export const SETTINGS_PLACES = [
  {
    label: null,
    sections: [
      { to: "/settings/appearance", label: "Appearance", icon: Palette },
      { to: "/settings/notifications", label: "Notifications", icon: Bell },
    ],
  },
  {
    label: "CI",
    sections: [
      { to: "/settings/alerts", label: "Alerts", icon: BellRing },
      { to: "/settings/monitors", label: "Monitors", icon: Eye, reads: RPC_METHODS.monitorsStatus },
      { to: "/settings/changes", label: "Changes", icon: SlidersHorizontal, reads: RPC_METHODS.proposalsList },
    ],
  },
  { label: "Pull requests", sections: [{ to: "/repos", label: "Repositories", icon: FolderGit2, reads: RPC_METHODS.reviewsStatus }, { to: "/settings/reviews", label: "Reviews", icon: GitPullRequest }, { to: "/memory", label: "Review rules", icon: BookMarked, reads: RPC_METHODS.reviewsMemory }] },
  { label: "Agents", sections: [{ to: "/settings/providers", label: "Providers", icon: KeyRound, reads: RPC_METHODS.providersList }] },
  {
    label: "Connections",
    sections: [
      { to: "/settings/connections", label: "Environments", icon: Plug },
      { to: "/settings/github", label: "GitHub", icon: GitBranch },
      { to: "/settings/access", label: "Access", icon: ShieldCheck, reads: RPC_METHODS.accessSessions },
    ],
  },
  { label: null, sections: [{ to: "/settings/about", label: "About", icon: Info }] },
] as const;

export type SettingsPlace = (typeof SETTINGS_PLACES)[number]["sections"][number];

export const inSettings = (path: string) => path === "/settings" || path.startsWith("/settings/") || path === "/memory" || path === "/repos" || path.startsWith("/repos/");
