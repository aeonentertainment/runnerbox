import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { type } from "arktype";
import { REPO_NAME } from "../github/github-client.ts";
import { JOB_SIZE_NAMES } from "./sizing.ts";

// What `runnerbox init` was told, kept so a second run continues without asking again.
export const Answers = type({
  "+": "reject",
  v: "1",
  scope: type({ "+": "reject", org: "/^[A-Za-z0-9-]{1,39}$/" }).or({ "+": "reject", repo: type(REPO_NAME) }),
  label: "/^[\\w.-]{1,100}$/",
  size: type.enumerated(...JOB_SIZE_NAMES),
  slots: "1 <= number.integer <= 64",
  // How runners register: the token file, or `serve`'s GitHub App sign-in for an org. Set once the
  // GitHub step has checked one works.
  "registration?": "'token' | 'app'",
  // Whether the VM also gets runnerbox-dev, which most repositories' jobs need.
  "devImage?": "boolean",
});

export type Answers = typeof Answers.infer;

export async function readAnswers(path: string): Promise<Answers | null> {
  const text = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (text === null) return null;
  const answers = Answers(JSON.parse(text));
  if (answers instanceof type.errors) throw new Error(`${path} isn't what runnerbox init writes: ${answers.summary}. Delete it to answer again.`);
  return answers;
}

export async function writeAnswers(path: string, answers: Answers) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, `${JSON.stringify(answers, null, 2)}\n`, { mode: 0o600 });
}

// Adds to the saved answers, as a later step learns more.
export async function updateAnswers(path: string, change: Partial<Pick<Answers, "registration" | "devImage">>) {
  const saved = await readAnswers(path);
  if (!saved) throw new Error(`${path} is missing, though the questions ran.`);
  await writeAnswers(path, { ...saved, ...change });
}
