import type { InstallState } from "@runnerbox/contracts";

type Base = NonNullable<InstallState["bases"]>[number];
export type BaseNote = { readonly name: string; readonly tone: "warning" | "muted"; readonly text: string };

// What to tell the owner about one base image that isn't current, and how loudly.
const NOTES: Record<Exclude<Base["status"], "current">, { readonly tone: BaseNote["tone"]; readonly text: (name: string) => string }> = {
  building: { tone: "muted", text: (name) => `Building ${name} from this release of runnerbox. Jobs keep the one there until it's done.` },
  waiting: { tone: "muted", text: (name) => `${name} from this release of runnerbox builds once the machine has memory for it.` },
  failed: { tone: "warning", text: (name) => `${name} from this release of runnerbox failed to build. Jobs keep the one there, and it's tried again within 5 minutes.` },
  not_ours: { tone: "warning", text: (name) => `${name} in the VM wasn't built by runnerbox, so updates don't keep it current. To hand it over, run docker image rm ${name} in the VM.` },
  other_install: { tone: "muted", text: (name) => `${name} in the VM is kept by another install on it, so this one leaves it as it is.` },
  not_kept: { tone: "warning", text: (name) => `${name} isn't kept current by runnerbox yet. Rebuild it in the VM after runnerbox-base updates, so its jobs get the newer runner too.` },
};

// A sentence for each of runnerbox's base images that isn't simply current; a current one says nothing.
export function baseNotes(bases: ReadonlyArray<Base>): ReadonlyArray<BaseNote> {
  return bases.flatMap(({ name, status }) => (status === "current" ? [] : [{ name, tone: NOTES[status].tone, text: NOTES[status].text(name) }]));
}
