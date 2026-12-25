import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { type } from "arktype";

// What init itself made on this machine, so --undo removes that and nothing a person made by
// hand at the same paths, and a VM it left half made is redone rather than counted.
export const Made = type({
  "+": "reject",
  v: "1",
  // Files and folders, by path.
  files: "string[]",
  // The sha256 of what init last wrote to each file it keeps up to date, so an edit since shows.
  "written?": { "[string]": "string" },
  // The VM as init launched create.sh for it. `launched` until create.sh says it found nothing in
  // the way, so a VM that was already here is never init's; then `creating` until create.sh
  // finished, so one cut short is removed and made again, by these values, whatever vm.json says now;
  // `resizing` once a new size was agreed to, which removes and remakes it the same way.
  // `launch` is the ID init passed this run of create.sh, which its marker must hold.
  "vm?": { "+": "reject", name: "string", pool: "string", network: "string", address: "string", launch: "string", state: "'launched' | 'creating' | 'resizing' | 'made'" },
  // The drop-in init wrote, whether the template was init's too, and when init last started the service.
  "service?": { "+": "reject", wroteTemplate: "boolean", startedAt: "string" },
});

export type Made = typeof Made.infer;

const NOTHING: Made = { v: 1, files: [] };

export async function readMade(path: string): Promise<Made> {
  const text = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (text === null) return NOTHING;
  const made = Made(JSON.parse(text));
  if (made instanceof type.errors) throw new Error(`${path} isn't what runnerbox init writes: ${made.summary}`);
  return made;
}

// Changes the record, written whole and then renamed, so a cut-short write leaves the old one.
export async function updateMade(path: string, change: (made: Made) => Made) {
  const next = change(await readMade(path));
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(`${path}.new`, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  await rename(`${path}.new`, path);
}

// Notes files init wrote.
export const madeFiles = (path: string, ...files: string[]) => updateMade(path, (made) => ({ ...made, files: [...new Set([...made.files, ...files])] }));

// Notes what init just wrote to `file`.
export const madeWritten = (path: string, file: string, sha256: string) => updateMade(path, (made) => ({ ...made, written: { ...made.written, [file]: sha256 } }));
