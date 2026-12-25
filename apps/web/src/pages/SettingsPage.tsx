import { Navigate, Outlet, useRouterState } from "@tanstack/react-router";
import { PageBar } from "../components/PageBar.tsx";
import { Waiting } from "../components/Waiting.tsx";
import { SettingsNav } from "../components/settings/SettingsNav.tsx";
import { useMediaQuery } from "../hooks/useMediaQuery.ts";
import { useSettingsPlaces } from "../hooks/useSettingsPlaces.ts";
import { useSignedInToGitHub } from "../hooks/useSignedInToGitHub.ts";
import { isOpen } from "../lib/places.ts";

// Settings: its sections on the left and the open one beside them. Where there's room for only one,
// "/settings" is the list, and each section leads back to it. Otherwise "/settings" opens on GitHub
// while the server isn't signed in to it, since most of the app reads through it, and on Providers
// once it is. A section outside "/settings", such as Repositories, names itself.
export function SettingsPage() {
  const path = useRouterState({ select: (state) => state.location.pathname });
  const narrow = useMediaQuery("max-md");
  const places = useSettingsPlaces();
  const list = path === "/settings";
  const signedIn = useSignedInToGitHub();
  const open = places.flatMap((group) => group.sections).find((section) => isOpen(section.to, path));
  if (list && !narrow) return signedIn === null ? <Waiting /> : <Navigate to={signedIn ? "/settings/providers" : "/settings/github"} search replace />;
  if (list) {
    return (
      <>
        <PageBar title="Settings" />
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
          <SettingsNav path={path} />
        </div>
      </>
    );
  }
  return (
    <div className="flex min-h-0 flex-1">
      {narrow ? null : (
        <div className="w-56 shrink-0 overflow-y-auto px-3 pt-4 pb-6 lg:w-60 lg:pl-5">
          <SettingsNav path={path} />
        </div>
      )}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {open && path.startsWith("/settings/") ? <PageBar title={open.label} width="readable" parent={narrow ? { to: "/settings", label: "Settings" } : undefined} /> : null}
        <Outlet />
      </div>
    </div>
  );
}
