import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { type Review, type ReviewFinding, RPC_METHODS } from "@runnerbox/contracts";
import { answerOf } from "../lib/answer.ts";
import { dataUrlOf } from "../lib/dataUrl.ts";
import { askQuestion, findingFile } from "../lib/reviewWords.ts";
import { runtime } from "../runtime.ts";
import { chatDockAskedAtom, chatDockOpenAtom } from "../state/chatDock.ts";
import { capabilitiesAtom } from "../state/connections.ts";
import { accountsAtom } from "../state/providers.ts";
import { useMay } from "./useMay.ts";

// Ask the agent: a new chat thread on the review's own machine, run on the account the owner's
// turns use by default, which the question names. The finding goes as an attached text file, which
// the server fences as untrusted data, so nothing the author can steer is in the question. The dock
// then opens on that thread, on that machine, whichever one the switcher shows.
export function useAskAboutFinding(environmentId: string) {
  const { chat } = useAtomValue(capabilitiesAtom(environmentId));
  const may = useMay(environmentId);
  const accounts = answerOf(useAtomValue(accountsAtom(environmentId))).data;
  const openChat = useAtomSet(chatDockOpenAtom);
  const showAsked = useAtomSet(chatDockAskedAtom);
  const account = accounts?.find((each) => each.isDefault)?.label ?? null;
  return {
    available: chat && may(RPC_METHODS.threadsStartTurn),
    ask: async (review: Review, finding: ReviewFinding) => {
      const file = new Blob([findingFile(review, finding)], { type: "text/plain" });
      const { id: staged } = await runtime.run(environmentId, (client) => client["threads.stageAttachment"]({ name: "finding.txt", size: file.size }));
      const url = await dataUrlOf(file);
      const { attachment } = await runtime.run(environmentId, (client) => client["threads.attachmentChunk"]({ id: staged, offset: 0, data: url.slice(url.indexOf(",") + 1) }));
      if (attachment === null) throw new Error("The server didn't take the finding.");
      const { id } = await runtime.run(environmentId, (client) => client["threads.createChat"]());
      await runtime.run(environmentId, (client) => client["threads.startTurn"]({ id, text: askQuestion(review, account), attachments: [attachment.id] }));
      showAsked({ environmentId, threadId: id });
      openChat(true);
    },
  };
}
