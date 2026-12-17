import { useUpdateEverything } from "../../state/updateEverything.ts";
import { UpdateIdleRow } from "./UpdateIdleRow.tsx";
import { UpdateRunRow } from "./UpdateRunRow.tsx";

// The top bar's Update: one button that updates every connected machine's server, then this app.
// Renders nothing when there's nothing to update.
export function UpdateEverything() {
  const run = useUpdateEverything((state) => state.run);
  return run ? <UpdateRunRow run={run} /> : <UpdateIdleRow />;
}
