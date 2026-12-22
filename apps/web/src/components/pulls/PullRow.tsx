import type { PullRequest } from "@runnerbox/contracts";
import { Link } from "@tanstack/react-router";
import type { LucideIcon } from "lucide-react";
import { formatAge } from "../../lib/format.ts";
import { pullSaid } from "../../lib/pullWords.ts";
import type { RootSearch } from "../../lib/search.ts";
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "../ui/item.tsx";

// One pull request in the list: where it stands as a mark and in words, its title and its age.
// `said` stands in for what an open one's review and checks say, as for one that merged.
export function PullRow({ pull, active, said = pullSaid(pull) }: { pull: PullRequest; active: boolean; said?: { readonly icon: LucideIcon; readonly tone: string; readonly words: string } }) {
  const { icon: Mark, tone, words } = said;
  const [owner = "", name = ""] = pull.repo.split("/");
  return (
    <li className="list-none">
      <Item
        size="xs"
        aria-current={active ? "page" : undefined}
        className="flex-nowrap items-start rounded-lg lg:aria-[current=page]:bg-accent [a]:hover:bg-accent/60"
        render={<Link to="/pulls/$owner/$name/$number" params={{ owner, name, number: String(pull.number) }} search={(previous: RootSearch) => previous} />}
      >
        <ItemMedia variant="icon" className={tone}>
          <Mark aria-hidden />
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="block w-full truncate">{pull.title}</ItemTitle>
          <ItemDescription className="line-clamp-1">
            #{pull.number} · {words} · {pull.author}
          </ItemDescription>
        </ItemContent>
        <ItemActions className="text-muted-foreground text-xs tabular-nums">{formatAge(pull.updatedAt)}</ItemActions>
      </Item>
    </li>
  );
}
