import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { type Review, type ReviewFinding, RPC_METHODS, type ThreadSubject } from "@runnerbox/contracts";
import { answerOf } from "../lib/answer.ts";
import { askPrompt } from "../lib/reviewWords.ts";
import { appAtomRegistry } from "../rpc/atomRegistry.ts";
import { runtime } from "../runtime.ts";
import { chatDockOpenAtom } from "../state/chatDock.ts";
import { capabilitiesAtom } from "../state/connections.ts";
import { accountsAtom } from "../state/providers.ts";
import { subjectThreadsAtom } from "../state/threads.ts";
import { useMay } from "./useMay.ts";

const CHAT: ThreadSubject = { _tag: "general" };

// Ask the agent: a new chat thread whose first question is the finding (askPrompt), run on the
// account the owner's turns use by default, which its first line names, opened in the dock beside
// the review. `account` is that account's name, or null when the server doesn't list accounts.
export function useAskAboutFinding(environmentId: string) {
  const { chat } = useAtomValue(capabilitiesAtom(environmentId));
  const may = useMay(environmentId);
  const accounts = answerOf(useAtomValue(accountsAtom(environmentId))).data;
  const openChat = useAtomSet(chatDockOpenAtom);
  const account = accounts?.find((each) => each.isDefault)?.label ?? null;
  return {
    available: chat && may(RPC_METHODS.threadsStartTurn),
    ask: async (review: Review, finding: ReviewFinding) => {
      const { id } = await runtime.run(environmentId, (client) => client["threads.createChat"]());
      await runtime.run(environmentId, (client) => client["threads.startTurn"]({ id, text: askPrompt(review, finding, account) }));
      // The dock opens on the newest chat, which is this one.
      appAtomRegistry.refresh(subjectThreadsAtom({ environmentId, subject: CHAT }));
      openChat(true);
    },
  };
}
