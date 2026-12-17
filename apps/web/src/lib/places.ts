import { ChartColumn, ChartLine, FlaskConical, Gauge, GitPullRequest, House, ListTree, Server } from "lucide-react";

// The pages the top bar names, in order, and those under its Insights menu. `reviews` marks the ones
// a server older than reviews can't answer. Everything that sets runnerbox up is under Settings.
export const PLACES = [
  { to: "/", label: "Home", icon: House, reviews: false },
  { to: "/pulls", label: "Pull requests", icon: GitPullRequest, reviews: true },
  { to: "/runs", label: "Runs", icon: ListTree, reviews: false },
  { to: "/runners", label: "Runners", icon: Server, reviews: false },
] as const;

export const INSIGHTS = [
  { to: "/overview", label: "Overview", icon: ChartLine, reviews: false },
  { to: "/flaky", label: "Flaky tests", icon: FlaskConical, reviews: false },
  { to: "/speed", label: "Speed and cost", icon: Gauge, reviews: false },
  { to: "/insights", label: "Review results", icon: ChartColumn, reviews: true },
] as const;

// Each owns the pages under it, such as a run. Home, at "/", opens its items under "/inbox".
export const isOpen = (to: string, path: string) => path === to || path.startsWith(`${to === "/" ? "/inbox" : to}/`);
