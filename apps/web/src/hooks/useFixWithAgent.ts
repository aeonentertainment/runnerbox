import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { type Review, type ReviewFinding, RPC_METHODS, type ThreadSubject } from "@runnerbox/contracts";
import { answerOf } from "../lib/answer.ts";
import { findingPrompt } from "../lib/reviewWords.ts";
import { appAtomRegistry } from "../rpc/atomRegistry.ts";
import { runtime } from "../runtime.ts";
import { chatDockOpenAtom } from "../state/chatDock.ts";
import { capabilitiesAtom } from "../state/connections.ts";
import { accountsAtom } from "../state/providers.ts";
import { subjectThreadsAtom } from "../state/threads.ts";
import { useMay } from "./useMay.ts";

const CHAT: ThreadSubject = { _tag: "general" };

// Fix with an agent: a new chat thread whose first question is the finding, as its Copy prompt
// words it, run on the account the owner's turns use by default, opened in the dock. `account` is
// that account's name, for saying so, or null when the server doesn't list accounts.
export function useFixWithAgent(environmentId: string) {
  const { chat } = useAtomValue(capabilitiesAtom(environmentId));
  const may = useMay(environmentId);
  const accounts = answerOf(useAtomValue(accountsAtom(environmentId))).data;
  const openChat = useAtomSet(chatDockOpenAtom);
  return {
    available: chat && may(RPC_METHODS.threadsStartTurn),
    account: accounts?.find((account) => account.isDefault)?.label ?? null,
    ask: async (review: Review, finding: ReviewFinding) => {
      const { id } = await runtime.run(environmentId, (client) => client["threads.createChat"]());
      await runtime.run(environmentId, (client) => client["threads.startTurn"]({ id, text: findingPrompt(review, finding) }));
      // The dock opens on the newest chat, which is this one.
      appAtomRegistry.refresh(subjectThreadsAtom({ environmentId, subject: CHAT }));
      openChat(true);
    },
  };
}
