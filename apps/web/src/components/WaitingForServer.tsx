import { Outlet } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import { useStore } from "zustand";
import { useActiveEnvironment } from "../hooks/useEnvironment.ts";
import { answerOf } from "../lib/answer.ts";
import { runtime } from "../runtime.ts";
import { aboutAtom } from "../state/serverStatus.ts";
import { Waiting } from "./Waiting.tsx";

// Holds back pages whose server hasn't answered since the app opened. One that answered and then
// dropped keeps its pages. `everyMachine` is for pages that add up all the saved machines: one that
// answers is enough.
export function WaitingForServer({ everyMachine = false }: { everyMachine?: boolean }) {
  const { environment, connection } = useActiveEnvironment();
  const answered = answerOf(useAtomValue(aboutAtom(environment?.environmentId ?? ""))).data !== undefined;
  const anotherAnswers = useStore(runtime.store, (state) => Object.values(state.connections).some((each) => each.status === "connected"));
  return !environment || answered || connection?.status === "connected" || (everyMachine && anotherAnswers) ? <Outlet /> : <Waiting />;
}
