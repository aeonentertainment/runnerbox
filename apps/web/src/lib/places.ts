import { BookMarked, ChartColumn, ChartLine, FlaskConical, FolderGit2, Gauge, GitPullRequest, ListTree, Server } from "lucide-react";

// Every page the sidebar and the phone's bar lead to, in order. `reviews` marks the ones a server
// older than reviews can't answer.
export const PLACES = {
  work: {
    label: null,
    pages: [
      { to: "/", label: "Overview", icon: ChartLine, reviews: false },
      { to: "/pulls", label: "Pull requests", icon: GitPullRequest, reviews: true },
      { to: "/runs", label: "Runs", icon: ListTree, reviews: false },
      { to: "/runners", label: "Runners", icon: Server, reviews: false },
    ],
  },
  understand: {
    label: "Understand",
    pages: [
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

// Overview, at "/", is open only there; the others also own the pages under them, such as a run.
export const isOpen = (to: string, path: string) => path === to || (to !== "/" && path.startsWith(`${to}/`));
