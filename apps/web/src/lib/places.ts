import { BookMarked, CircleDot, ChartColumn, ChartLine, FlaskConical, FolderGit2, Gauge, GitPullRequest, ListTree, Server } from "lucide-react";

// Every page the sidebar and the phone's bar lead to, in order. `reviews` marks the ones a server
// older than reviews can't answer.
export const PLACES = {
  work: {
    label: null,
    pages: [
      { to: "/", label: "Needs you", icon: CircleDot, reviews: false },
      { to: "/pulls", label: "Pull requests", icon: GitPullRequest, reviews: true },
      { to: "/runs", label: "Runs", icon: ListTree, reviews: false },
      { to: "/runners", label: "Runners", icon: Server, reviews: false },
    ],
  },
  understand: {
    label: "Understand",
    pages: [
      { to: "/overview", label: "Overview", icon: ChartLine, reviews: false },
      { to: "/flaky", label: "Flaky tests", icon: FlaskConical, reviews: false },
      { to: "/speed", label: "Speed and cost", icon: Gauge, reviews: false },
      { to: "/insights", label: "Review results", icon: ChartColumn, reviews: true },
    ],
  },
  setUp: {
    label: "Set up",
    pages: [
      { to: "/repos", label: "Repositories", icon: FolderGit2, reviews: true },
      { to: "/memory", label: "Review rules", icon: BookMarked, reviews: true },
    ],
  },
} as const;

export type Place = (typeof PLACES)[keyof typeof PLACES]["pages"][number];

// Each owns the pages under it, such as a run. What needs the owner, at "/", opens its items under "/inbox".
export const isOpen = (to: string, path: string) => path === to || path.startsWith(`${to === "/" ? "/inbox" : to}/`);
