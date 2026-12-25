import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { InitContext, InitStep } from "./init-step.ts";
import { differences } from "./json-differences.ts";
import { madeFiles, madeWritten, readMade } from "./made.ts";

type AnsweredFile = {
  id: string;
  title: string;
  path: (context: InitContext) => string;
  // What the answers make of the file now.
  expected: (context: InitContext) => Promise<unknown>;
  mode: number;
  // Asked before the file is rewritten, once its differences are shown; false keeps it, null asks
  // the default question.
  beforeRewrite?: (context: InitContext) => Promise<boolean | null>;
  // Asked when --yes keeps a file edited since init wrote it; throws to stop if keeping it can't work.
  keptUnderYes?: (context: InitContext, kept: unknown) => Promise<void>;
};

const current = async (path: string): Promise<unknown> => {
  const text = await readFile(path, "utf8").catch(() => null);
  if (text === null) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return "a file that isn't JSON";
  }
};

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

// A JSON file made from the answers. It's done while it matches them. One that differs, from an
// edit or from answers given again, is shown line by line and rewritten only on a yes, with a .bak
// kept first. One edited since init last wrote it, such as a kind added by hand, is kept unless the
// person says otherwise: no is the default, and --yes never overwrites it.
export function answeredFile({ id, title, path, expected, mode, beforeRewrite, keptUnderYes }: AnsweredFile): InitStep {
  return {
    id,
    title,
    done: async (context) => differences(await current(path(context)), await expected(context)).length === 0,
    run: async (context) => {
      const { prompter, paths } = context;
      const file = path(context);
      const now = await expected(context);
      const was = await current(file);
      if (was !== undefined) {
        const text = await readFile(file, "utf8");
        const asWritten = (await readMade(paths.made)).written?.[file] === sha256(text);
        prompter.say(`${file} differs from what the answers make of it:`);
        for (const line of differences(was, now)) prompter.say(`  ${line}`);
        if (!asWritten && prompter.unattended) {
          await keptUnderYes?.(context, was);
          return prompter.say("  Kept as it is: it changed since init wrote it, and --yes doesn't overwrite a change. Run init without --yes to choose.");
        }
        const asked = (await beforeRewrite?.(context)) ?? null;
        const rewrite = asked ?? (await prompter.confirm(`Rewrite ${file} to match the answers?${asWritten ? "" : " It changed since init wrote it."} The file as it is now is kept beside it as a .bak.`, asWritten));
        if (!rewrite) return prompter.say("  Kept as it is.");
        const backup = `${file}.${new Date().toISOString().replaceAll(":", "-")}.bak`;
        await copyFile(file, backup);
        // A copy of init's own file is init's to remove; one of a person's file holds their original.
        if ((await readMade(paths.made)).files.includes(file)) await madeFiles(paths.made, backup);
      }
      const text = `${JSON.stringify(now, null, 2)}\n`;
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(file, text, { mode });
      await madeWritten(paths.made, file, sha256(text));
      // Only a file init created is init's to remove; one a person made stays theirs.
      if (was === undefined) await madeFiles(paths.made, file);
    },
  };
}
