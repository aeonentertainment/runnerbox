import { Outlet } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import * as m from "motion/react-m";
import { useStore } from "zustand";
import { useActiveEnvironment } from "../hooks/useEnvironment.ts";
import { answerOf } from "../lib/answer.ts";
import { runtime } from "../runtime.ts";
import { aboutAtom } from "../state/serverStatus.ts";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty.tsx";

// Stands in for pages whose server hasn't answered since the app opened, so none shows zeros or a
// blank as if that were the answer. A server that answered and then dropped keeps its pages.
// `everyMachine` is for pages that add up all the saved machines: one that answers is enough.
export function WaitingForServer({ everyMachine = false }: { everyMachine?: boolean }) {
  const { environment, connection } = useActiveEnvironment();
  const answered = answerOf(useAtomValue(aboutAtom(environment?.environmentId ?? ""))).data !== undefined;
  const anotherAnswers = useStore(runtime.store, (state) => Object.values(state.connections).some((each) => each?.status === "connected"));
  if (!environment || answered || connection?.status === "connected" || (everyMachine && anotherAnswers)) return <Outlet />;
  const offline = connection?.status === "disconnected";
  return (
    // Most connect before this shows.
    <m.div key={offline ? "offline" : "connecting"} role="status" className="flex flex-1" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: offline ? 0 : 0.6 }}>
      <Empty>
        <EmptyHeader>
          <EmptyTitle>{offline ? `Can't reach ${environment.label}` : `Connecting to ${environment.label}`}</EmptyTitle>
          {offline ? <EmptyDescription>This fills in when it answers. Check that the machine is on and Runnerbox is running there.</EmptyDescription> : null}
        </EmptyHeader>
      </Empty>
    </m.div>
  );
}
