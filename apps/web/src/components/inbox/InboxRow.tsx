import type { useRender } from "@base-ui/react/use-render";
import * as m from "motion/react-m";
import type { ReactNode } from "react";
import type { RowStatus } from "../../lib/inboxWords.ts";
import { cn } from "../../lib/utils.ts";
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "../ui/item.tsx";

// One row of the list: its state as a mark, its title, then where it is and what it costs. `render`
// is the link it opens. A row that needs nothing from the owner yet stays dim. A row that leaves,
// once settled, fades while the rest close up. `children` sit under it, such as a draft.
export function InboxRow({ status, title, meta, age, active, dim, render, children }: {
  status: RowStatus;
  title: string;
  meta: string;
  age: string;
  active: boolean;
  dim?: boolean;
  render: useRender.RenderProp;
  children?: ReactNode;
}) {
  const Mark = status.icon;
  return (
    <m.li layout="position" exit={{ opacity: 0 }} className="list-none">
      <Item
        size="xs"
        aria-current={active ? "page" : undefined}
        className={cn("flex-nowrap items-start rounded-lg lg:aria-[current=page]:bg-accent [a]:hover:bg-accent/60", dim && "opacity-60")}
        render={render}
      >
        <ItemMedia variant="icon" className={status.tone} title={status.label}>
          <Mark aria-label={status.label} />
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="block w-full truncate">{title}</ItemTitle>
          <ItemDescription className="line-clamp-1">{meta}</ItemDescription>
          {children}
        </ItemContent>
        <ItemActions className="text-muted-foreground text-xs tabular-nums">{age}</ItemActions>
      </Item>
    </m.li>
  );
}
