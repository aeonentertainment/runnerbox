// Makes the README's recording of `runnerbox report`: the real CLI and its renderer, run against a
// stand-in GitHub with a made-up week, never a real repository. Run it again when the output
// changes:
//   node scripts/report-recording/main.ts
// It writes docs/images/report-dark.svg and docs/images/report-light.svg.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type } from "arktype";
import { type Frame, renderSvg } from "./svg.ts";
import { createTerminal } from "./terminal.ts";

const COMMAND = "runnerbox report owner/name";
const COLUMNS = 100;
// The command shows alone for this long before its output, as if just typed.
const PROMPT_MS = 700;
// Writes closer together than this show as one frame.
const FRAME_MS = 40;
const THEMES = {
  dark: { background: "#141414", text: "#ededed" },
  // GitHub's own code-block grey, so in its light theme the recording reads as a terminal block.
  light: { background: "#f6f8fa", text: "#1f2328" },
};

const Write = type({ ms: "number", stream: "'out' | 'err'", text: "string" });

const dir = mkdtempSync(join(tmpdir(), "runnerbox-recording-"));
try {
  const recording = join(dir, "recording.ndjson");
  // Colour on, as on most terminals, and nothing from this machine's own state or GitHub login.
  const { NO_COLOR: _, ...inherited } = process.env;
  const env = { ...inherited, RECORDING_OUT: recording, XDG_STATE_HOME: join(dir, "state"), GITHUB_TOKEN: "stand-in" };
  execFileSync(process.execPath, ["--import", "./scripts/report-recording/stand-in.ts", "src/main.ts", "report", "owner/name"], { env, stdio: "inherit" });

  const writes = readFileSync(recording, "utf8")
    .trim()
    .split("\n")
    .map((text) => Write.assert(JSON.parse(text)));
  const terminal = createTerminal();
  terminal.write(`\x1b[2m$\x1b[22m ${COMMAND}\n`);
  const frames: Frame[] = [{ ms: 0, screen: terminal.screen() }];
  const first = writes[0]?.ms ?? 0;
  for (const { ms, text } of writes) {
    terminal.write(text);
    const at = PROMPT_MS + ms - first;
    const frame = { ms: at, screen: terminal.screen() };
    if (at - frames.at(-1)!.ms < FRAME_MS) frames[frames.length - 1] = { ...frame, ms: frames.at(-1)!.ms };
    else frames.push(frame);
  }

  for (const [name, theme] of Object.entries(THEMES)) {
    const path = join("docs", "images", `report-${name}.svg`);
    writeFileSync(path, renderSvg(frames, COLUMNS, theme, `${COMMAND}: a verdict on a week of CI, then the jobs that used the most runner time`));
    console.log(`Wrote ${path}: ${frames.length} frames over ${(frames.at(-1)!.ms / 1000).toFixed(1)}s, ${Math.round(statSync(path).size / 1024)} KB.`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
