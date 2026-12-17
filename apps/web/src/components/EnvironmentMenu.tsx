import { useNavigate } from "@tanstack/react-router";
import { ChevronDown } from "lucide-react";
import { useStore } from "zustand";
import { useActiveEnvironment } from "../hooks/useEnvironment.ts";
import { runtime } from "../runtime.ts";
import type { RootSearch } from "../lib/search.ts";
import { usePreferences } from "../state/preferences.ts";
import { useRestarting } from "../state/serverUpdates.ts";
import { ConnectionState } from "./ConnectionState.tsx";
import { Button } from "./ui/button.tsx";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuTrigger } from "./ui/menu.tsx";

// The top bar's start: which environment this window shows and whether it's connected, with the
// others a click away.
export function EnvironmentMenu() {
  const { environment, connection } = useActiveEnvironment();
  const environments = useStore(runtime.store, (state) => state.environments);
  const connections = useStore(runtime.store, (state) => state.connections);
  const restarting = useRestarting();
  const setActive = usePreferences((state) => state.setActive);
  const navigate = useNavigate();
  return (
    <Menu>
      <MenuTrigger render={<Button variant="ghost" className="max-w-full min-w-0 px-2" aria-label="Environments" />}>
        <span className="truncate font-semibold">{environment?.label ?? "No environment"}</span>
        {environment ? <ConnectionState connection={connection} restarting={restarting.has(environment.environmentId)} short className="font-normal text-xs" /> : null}
        <ChevronDown className="text-muted-foreground" />
      </MenuTrigger>
      <MenuPopup className="w-64" align="start">
        <MenuGroup>
          <MenuGroupLabel>Environments</MenuGroupLabel>
          {environments.map((saved) => (
            <MenuItem key={saved.environmentId} onClick={() => setActive(saved.environmentId)}>
              <span className={saved.environmentId === environment?.environmentId ? "flex-1 font-medium" : "flex-1"}>{saved.label}</span>
              <ConnectionState connection={connections[saved.environmentId]} restarting={restarting.has(saved.environmentId)} className="text-xs" />
            </MenuItem>
          ))}
        </MenuGroup>
        <MenuItem onClick={() => void navigate({ to: "/settings/connections", search: (previous: RootSearch) => previous })}>Add or manage environments</MenuItem>
      </MenuPopup>
    </Menu>
  );
}
