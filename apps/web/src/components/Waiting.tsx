import * as m from "motion/react-m";
import { useEffect, useState } from "react";
import { useActiveEnvironment } from "../hooks/useEnvironment.ts";
import { runtime } from "../runtime.ts";
import { Button } from "./ui/button.tsx";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty.tsx";

const SHOWS_AFTER_SECONDS = 0.6;
const OVERDUE_AFTER_MS = 8_000;

// What a page shows in place of an answer it doesn't have, so a missing one never looks like an
// empty one. Most answers come before it fades in. Many reads are asked again on their own after a
// failure, without saying they failed, so one that's long overdue is treated as failed; `failed` is
// for a read that says so at once.
export function Waiting({ failed = false }: { failed?: boolean }) {
  const { environment, connection } = useActiveEnvironment();
  const [overdue, setOverdue] = useState(false);
  // Counted again from each new connection. A timer is outside React.
  const since = connection?.status === "connected" ? connection.since : null;
  useEffect(() => {
    setOverdue(false);
    const timer = setTimeout(() => setOverdue(true), OVERDUE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [since]);
  if (!environment) return null;
  const { environmentId, label } = environment;
  const offline = connection?.status === "disconnected";
  const unanswered = connection?.status === "connected" && (failed || overdue);
  const title = offline ? `Can't reach ${label}` : unanswered ? `${label} didn't answer` : connection?.status === "connected" ? `Reading from ${label}` : `Connecting to ${label}`;
  return (
    <m.div key={offline || unanswered ? "stuck" : "waiting"} role="status" className="flex flex-1" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: offline || unanswered ? 0 : SHOWS_AFTER_SECONDS }}>
      <Empty>
        <EmptyHeader>
          <EmptyTitle>{title}</EmptyTitle>
          {offline ? <EmptyDescription>This fills in when it answers. Check that the machine is on and Runnerbox is running there.</EmptyDescription> : null}
          {unanswered ? <EmptyDescription>It's connected, but it couldn't answer for this page. It may be busy, or its server may be older than this app.</EmptyDescription> : null}
        </EmptyHeader>
        {unanswered ? (
          <EmptyContent>
            <Button size="sm" variant="outline" onClick={() => runtime.reconnect(environmentId)}>
              Ask again
            </Button>
          </EmptyContent>
        ) : null}
      </Empty>
    </m.div>
  );
}
