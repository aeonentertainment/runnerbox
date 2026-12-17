import { SETTINGS_PLACES, type SettingsPlace } from "../lib/settingsPlaces.ts";
import { useActiveEnvironment } from "./useEnvironment.ts";
import { useMay } from "./useMay.ts";

// The settings sections this session can read on the active machine, with no group left empty.
export function useSettingsPlaces() {
  const { environment } = useActiveEnvironment();
  const may = useMay(environment?.environmentId ?? "");
  const shown = (section: SettingsPlace) => !("reads" in section) || environment === undefined || may(section.reads);
  return SETTINGS_PLACES.map((group) => ({ label: group.label, sections: group.sections.filter(shown) })).filter((group) => group.sections.length > 0);
}
