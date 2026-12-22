import { type FirstRunInput, type InputRules, readFirstRunInput } from "./firstRunInput.ts";

// The SSH reading the person chose for exactly this text: by "over SSH" or a found row.
export type ChosenHost = { readonly text: string; readonly host: string; readonly name: string; readonly sshPort: number | null };

// What the field's text is taken for: the SSH host the person chose for it, until the text changes,
// so Enter in the SSH options retries that host; otherwise what `readFirstRunInput` decides.
export function readField(text: string, rules: InputRules, knownHosts: ReadonlyArray<string>, chosen: ChosenHost | null): FirstRunInput {
  if (chosen !== null && chosen.text === text) return { kind: "ssh", host: chosen.host, name: chosen.name, sshPort: chosen.sshPort };
  return readFirstRunInput(text, rules, knownHosts);
}
