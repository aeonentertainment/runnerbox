import { ALL_SCOPES, type AuthScope } from "@runnerbox/contracts";
import { SCOPE_WORDS } from "./vocabulary.ts";

const READING: ReadonlyArray<AuthScope> = ["history:read", "runners:read"];

// What a new pairing code usually gives, narrowest first, so nobody has to weigh seven permissions
// to let a phone look at CI.
export const ACCESS_PRESETS = [
  { id: "read", label: "Look only", says: "Read job history and see runners.", scopes: READING },
  { id: "agent", label: "Look and ask the agent", says: "Also start threads and reviews, which use this machine's Claude or Codex account.", scopes: [...READING, "threads:operate"] },
  { id: "all", label: "Everything", says: "Also change how runners run, review settings, accounts, and who has access.", scopes: ALL_SCOPES },
] as const satisfies ReadonlyArray<{ id: string; label: string; says: string; scopes: ReadonlyArray<AuthScope> }>;

const capitalize = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

// What a session may do, in one word where one fits, and each permission it holds.
export function accessWords(scopes: ReadonlyArray<AuthScope>) {
  const held = ALL_SCOPES.filter((scope) => scopes.includes(scope));
  const words = held.map((scope) => SCOPE_WORDS[scope]);
  const each = capitalize(words.length <= 1 ? (words[0] ?? "nothing") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);
  if (held.length === ALL_SCOPES.length) return { short: "Everything", each };
  if (held.every((scope) => READING.includes(scope))) return { short: "Look only", each };
  return { short: `${held.length} of ${ALL_SCOPES.length} permissions`, each };
}
