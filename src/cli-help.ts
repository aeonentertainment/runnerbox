// What `runnerbox --help` and each command's --help say. Commands are grouped by what a person
// wants to do, with one example a group; each command's --help has its own. A new command is one
// entry in COMMANDS.

type Group = "See your CI" | "Open the app" | "Run jobs on your machine" | "The rest";

type Command = {
  // As typed, such as "setup check".
  name: string;
  args: string;
  what: string;
  example: string;
  group: Group;
};

export const COMMANDS: readonly Command[] = [
  { group: "See your CI", name: "report", args: "[owner/name]", what: "What's slow, flaky and waiting for a runner, read from GitHub", example: "runnerbox report owner/name" },
  { group: "See your CI", name: "summary", args: "[owner/name]", what: "A week of it as Markdown, from what report has read", example: "runnerbox summary owner/name --redact > week.md" },
  { group: "Open the app", name: "open", args: "[owner/name]", what: "The app in your browser, paired, filling with the repository's history", example: "runnerbox open owner/name" },
  { group: "Open the app", name: "serve", args: "", what: "This machine's history and runners, for the app and agents", example: "runnerbox serve" },
  { group: "Open the app", name: "pair", args: "", what: "A one-time code, good for 15 minutes, that pairs an app", example: "runnerbox pair" },
  { group: "Open the app", name: "link", args: "--relay <url>", what: "Reach this machine from anywhere, through Runnerbox Connect", example: "runnerbox link --relay https://relay.example.com" },
  { group: "Run jobs on your machine", name: "init", args: "[--print] [--undo]", what: "Set this machine up to run one repository's jobs, asking first", example: "runnerbox init" },
  { group: "Run jobs on your machine", name: "setup check", args: "", what: "Whether this machine can host the VM, and what to fix", example: "runnerbox setup check" },
  { group: "Run jobs on your machine", name: "setup fix", args: "<fix> | --needed", what: "Run the fixes setup check names, as root", example: "runnerbox setup fix --needed" },
  { group: "Run jobs on your machine", name: "vm render", args: "--config <file> --out <dir>", what: "Write the VM's seed, firewall and create.sh", example: "runnerbox vm render --config vm.json --out vm" },
  { group: "Run jobs on your machine", name: "host render", args: "--config <file> --out <dir>", what: "Write setup.sh, for jobs on this Mac's own OS", example: "runnerbox host render --config host.json --out host" },
  { group: "Run jobs on your machine", name: "up", args: "--config <file>", what: "Keep runners waiting for jobs, until stopped", example: "runnerbox up --config runnerbox.json" },
  { group: "Run jobs on your machine", name: "image", args: "--config <file> [--replace]", what: "Build runnerbox's images in the VM from this release", example: "runnerbox image --config runnerbox.json" },
  { group: "The rest", name: "mcp-token", args: "", what: "A token an MCP client reads history and runners with", example: "runnerbox mcp-token --label my-agent" },
  { group: "The rest", name: "link-status", args: "", what: "This machine's link to Runnerbox Connect", example: "runnerbox link-status" },
  { group: "The rest", name: "unlink", args: "", what: "Remove that link and its tunnel", example: "runnerbox unlink" },
  { group: "The rest", name: "codex-login", args: "", what: "Sign runnerbox's own Codex home in, for agent threads", example: "runnerbox codex-login" },
];

// Each group with the command a newcomer most likely wants from it, as its one example.
const GROUPS: readonly { group: Group; example: string | null }[] = [
  { group: "See your CI", example: "runnerbox report owner/name" },
  { group: "Open the app", example: "runnerbox open" },
  { group: "Run jobs on your machine", example: "runnerbox init" },
  { group: "The rest", example: null },
];
const NAME_WIDTH = 14;

// The whole list, under a screen: each command and what it's for, a group at a time.
export function overview() {
  const sections = GROUPS.map(({ group, example }) => [
    group,
    ...COMMANDS.filter((command) => command.group === group).map(({ name, what }) => `  ${name.padEnd(NAME_WIDTH)}${what}`),
    ...(example ? [`  $ ${example}`] : []),
  ]);
  return [
    "runnerbox: see what's slow and flaky in your GitHub Actions, then run them on machines you own.",
    "",
    ...sections.flatMap((lines) => [...lines, ""]),
    "runnerbox <command> --help says more about one, with an example. --version prints the version.",
  ].join("\n");
}

const REPORT = `runnerbox report [owner/name] [options]

Reads a repository's Actions history from GitHub, newest first, into a log on this machine, and
says what's slow, flaky and waiting for a runner. Without a name it uses the GitHub repository
this clone came from. On a terminal it answers within 30 seconds from the newest jobs; run it
again to read on. Ctrl-C stops reading and reports on what was read.

  runnerbox report owner/name
  runnerbox report owner/name --job test --since 30d

Which jobs
  --since <days>d      How far back (default 7d)
  --workflow <name>    Only this workflow
  --job <name>         Where one job's time goes, step by step, and on each runner type
  --repo <owner/name>  The repository, the same as naming it after report

How it reads
  --full               On a terminal, read everything first, not only the first 30 seconds
  --offline            Only what's already in the log, without calling GitHub

What it prints
  --all                Every job, not only the ten that used the most runner time
  --wide               Every column, the median and P90 of each, per runner type
  --by labels|runner   Group by the labels jobs asked for (default), or by runner name
  --markdown           Markdown, to paste into an issue
  --redact             Hash every name, with a key kept on this machine

It reads with GITHUB_TOKEN, or your gh login, or without either for a public repository.`;

const SUMMARY = `runnerbox summary [owner/name] [options]

A week of a repository's jobs as Markdown, from what report has read, without calling GitHub:
the jobs that used the most runner time, what up did, and how close the machines came to running
out. Without a name it uses the GitHub repository this clone came from.

  runnerbox summary owner/name --redact > week.md

  --since <days>d      How far back (default 7d)
  --by labels|runner   Group by the labels jobs asked for (default), or by runner name
  --redact             Hash every name, with a key kept on this machine, so it can be shared`;

// One command's help: report and summary have their own, the rest their line and example.
export function commandHelp(name: string) {
  if (name === "report") return REPORT;
  if (name === "summary") return SUMMARY;
  const command = COMMANDS.find((each) => each.name === name);
  return command ? `runnerbox ${command.name} ${command.args}`.trimEnd() + `\n\n${command.what}.\n\n  ${command.example}` : null;
}
