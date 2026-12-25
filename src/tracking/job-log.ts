import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type } from "arktype";
import { distinctJobs, JobRecord } from "./job-record.ts";
import { stateDir } from "./state-dir.ts";

export const defaultLogPath = (repo: string) => join(stateDir(), `${repo.replace("/", "__")}.ndjson`);

export function createJobLog(path: string) {
  // Every line as written, copies included. A sync reads these to see what each attempt already has.
  async function lines() {
    const text = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "";
      throw error;
    });

    const records: JobRecord[] = [];
    let skipped = 0;
    for (const line of text.split("\n")) {
      if (!line) continue;
      const parsed = parseLine(line);
      if (parsed) records.push(parsed);
      else skipped++;
    }
    if (skipped > 0) {
      console.error(`Warning: skipped ${skipped} unreadable lines. Jobs may be missing, so delete ${path} to rebuild it.`);
    }
    return records;
  }

  return {
    path,
    lines,

    async read() {
      return distinctJobs(await lines());
    },

    async append(records: readonly JobRecord[]) {
      if (records.length === 0) return;
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      // A write cut short, ours or another writer's, leaves half a line. Starting on a new line keeps
      // it from swallowing this record, and the empty line it leaves otherwise is skipped on read.
      const text = records.map((record) => `${JSON.stringify(record)}\n`).join("");
      await appendFile(path, `\n${text}`, { mode: 0o600 });
    },
  };
}

function parseLine(line: string) {
  try {
    const parsed = JobRecord(JSON.parse(line));
    return parsed instanceof type.errors ? null : parsed;
  } catch {
    return null;
  }
}
