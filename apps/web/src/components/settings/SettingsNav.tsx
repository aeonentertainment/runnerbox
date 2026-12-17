import { Link } from "@tanstack/react-router";
import { useSettingsPlaces } from "../../hooks/useSettingsPlaces.ts";
import { isOpen } from "../../lib/places.ts";
import type { RootSearch } from "../../lib/search.ts";
import { Item, ItemContent, ItemMedia, ItemTitle } from "../ui/item.tsx";
import { handleSettingsSectionKeyDown } from "./settingsSectionNavigation.ts";

// Settings' sections, grouped. Arrow keys move between them without opening them.
export function SettingsNav({ path }: { path: string }) {
  return (
    <nav aria-label="Settings" className="flex flex-col gap-5" onKeyDown={handleSettingsSectionKeyDown}>
      {useSettingsPlaces().map((group) => (
        <div key={group.sections[0]?.to}>
          {group.label ? <h2 className="px-2.5 pb-1 text-muted-foreground text-xs">{group.label}</h2> : null}
          {group.sections.map(({ to, label, icon: Icon }) => (
            <Item
              key={to}
              size="xs"
              className="py-1.5 text-muted-foreground aria-[current=page]:bg-accent aria-[current=page]:text-foreground [a]:hover:bg-accent/60"
              data-settings-section={to}
              aria-current={isOpen(to, path) ? "page" : undefined}
              render={<Link to={to} search={(previous: RootSearch) => previous} />}
            >
              <ItemMedia variant="icon">
                <Icon />
              </ItemMedia>
              <ItemContent>
                <ItemTitle className="font-normal">{label}</ItemTitle>
              </ItemContent>
            </Item>
          ))}
        </div>
      ))}
    </nav>
  );
}
