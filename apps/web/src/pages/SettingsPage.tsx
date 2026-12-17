import { Outlet, useRouterState } from "@tanstack/react-router";
import { PageBar } from "../components/PageBar.tsx";
import { useSettingsPlaces } from "../hooks/useSettingsPlaces.ts";

// Settings' open section, under a bar that names it. The sections themselves are in the app's
// sidebar, which lists them in place of the pages while Settings is open.
export function SettingsPage() {
  const path = useRouterState({ select: (state) => state.location.pathname });
  const open = useSettingsPlaces()
    .flatMap((group) => group.sections)
    .find((section) => section.to === path);
  return (
    <>
      <PageBar title={open?.label ?? "Settings"} trail={open ? ["Settings"] : []} />
      <div className="flex min-h-0 flex-1 flex-col">
        <Outlet />
      </div>
    </>
  );
}
