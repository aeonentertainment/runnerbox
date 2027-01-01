import { MAX_REVIEW_LINKS, RepoName, ReviewError, type ReviewLink } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import { useState } from "react";
import { useReviewLinks } from "../../hooks/useReviewLinks.ts";
import { SectionTitle } from "../runners/SectionTitle.tsx";
import { Button } from "../ui/button.tsx";
import { Checkbox } from "../ui/checkbox.tsx";
import { Input } from "../ui/input.tsx";

const link = "text-foreground underline underline-offset-4 hover:text-muted-foreground disabled:opacity-64";
const words = (cause: unknown) => (cause instanceof Error ? cause.message : "That didn't work.");
const isRepoName = Schema.is(RepoName);
// The server keeps the tick only on a repository that wasn't public when it was linked.
const seen = (each: ReviewLink) => (each.sameReaders ? "Private, ticked." : "Public.");
const sentence = (note: string) => (note === "" || /[.!?]$/.test(note) ? note : `${note}.`);

// One linked repository: what it is, for the reviewer, and who could see it when it was linked.
function LinkRow({ each, removing, onRemove }: { each: ReviewLink; removing: boolean; onRemove: (() => void) | null }) {
  return (
    <div className="flex items-start justify-between gap-6 py-2">
      <div className="min-w-0">
        <div className="break-all font-mono text-[13px]">{each.repo}</div>
        <div className="break-words text-muted-foreground text-xs">{[sentence(each.note), seen(each)].filter((part) => part !== "").join(" ")}</div>
      </div>
      {onRemove ? (
        <button type="button" className={`${link} shrink-0 text-xs`} disabled={removing} aria-label={`Remove ${each.repo}`} onClick={onRemove}>
          {removing ? "Removing" : "Remove"}
        </button>
      ) : null}
    </div>
  );
}

// "Also reads", on a repository's page: the other repositories its reviewer may read, and, for a
// session that may change them, linking and removing one. The server holds the rule on who may see
// what and answers every change; the tick is offered only once it says all a repository typed here
// lacks is the owner's word (`link_unconfirmed`), and a refusal shows in its words.
export function RepoLinks({ environmentId, repo, canConfigure }: { environmentId: string; repo: string; canConfigure: boolean }) {
  const { available, links, error, askAgain, link: linkRepo, remove } = useReviewLinks(environmentId, repo);
  const [typed, setTyped] = useState("");
  const [note, setNote] = useState("");
  // The name the server asked the owner's word for, and whether it's ticked.
  const [asksWord, setAsksWord] = useState<string | null>(null);
  const [ticked, setTicked] = useState(false);
  const [saving, setSaving] = useState<"link" | number | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  if (!available) return null;
  const name = typed.trim();
  const tickShown = asksWord !== null && asksWord === name;
  const settle = (work: Promise<unknown>, what: "link" | number, done: () => void) => {
    setSaving(what);
    setRefusal(null);
    work
      .then(done, (cause: unknown) => {
        if (what === "link" && cause instanceof ReviewError && cause.reason === "link_unconfirmed") {
          // Unticked each time it's offered, so a tick given for one repository never stands for another.
          setAsksWord(name);
          setTicked(false);
        }
        setRefusal(words(cause));
      })
      .finally(() => setSaving(null));
  };
  const add = () => {
    if (!isRepoName(name) || saving !== null) return;
    settle(linkRepo({ repo: name, note: note.trim(), sameReaders: tickShown && ticked }), "link", () => {
      setTyped("");
      setNote("");
      setAsksWord(null);
      setTicked(false);
    });
  };
  const full = links !== null && links.links.length >= MAX_REVIEW_LINKS;
  return (
    <section>
      <SectionTitle>Also reads</SectionTitle>
      {links === null ? (
        error === null ? (
          <p className="text-muted-foreground text-xs">Reading the linked repositories.</p>
        ) : (
          <p className="text-destructive text-xs">
            Couldn't read the linked repositories: {words(error)}{" "}
            <button type="button" className={link} onClick={askAgain}>
              Ask again
            </button>
          </p>
        )
      ) : (
        <>
          {links.links.length === 0 ? <p className="py-2 text-muted-foreground text-xs">Nothing else. Reviews read only {repo}.</p> : null}
          {links.links.map((each) => (
            <LinkRow key={each.id} each={each} removing={saving === each.id} onRemove={canConfigure && saving === null ? () => settle(remove(each.id), each.id, () => {}) : null} />
          ))}
          {canConfigure && full ? <p className="py-2 text-muted-foreground text-xs">That's the most a repository can link, {MAX_REVIEW_LINKS}.</p> : null}
          {canConfigure && !full ? (
            <form
              className="flex max-w-md flex-col gap-1.5 pt-2"
              onSubmit={(event) => {
                event.preventDefault();
                add();
              }}
            >
              <Input size="sm" font="mono" value={typed} maxLength={200} placeholder="owner/name" aria-label="Repository to link" autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(event) => setTyped(event.target.value)} />
              <Input size="sm" value={note} maxLength={200} placeholder="What it is, for the reviewer (optional)" aria-label="What it is, for the reviewer" onChange={(event) => setNote(event.target.value)} />
              {tickShown ? (
                <label className="flex items-start gap-2 pt-1 text-xs">
                  <Checkbox className="mt-0.5" checked={ticked} disabled={saving !== null} onCheckedChange={setTicked} />
                  <span className="min-w-0 break-words">
                    Everyone who can read {repo} may see what's in {name}.<span className="block text-muted-foreground">Outside collaborators on {repo} would see it too.</span>
                  </span>
                </label>
              ) : null}
              <div className="pt-1">
                <Button type="submit" size="sm" disabled={!isRepoName(name) || saving !== null}>
                  {saving === "link" ? "Linking" : "Link"}
                </Button>
              </div>
              {refusal ? <p className="break-words text-destructive text-xs">{refusal}</p> : null}
            </form>
          ) : null}
          {refusal && full ? <p className="break-words text-destructive text-xs">{refusal}</p> : null}
        </>
      )}
    </section>
  );
}
