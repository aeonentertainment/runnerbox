import { RPC_METHODS, type ReproduceNetwork, subjectKey, type ThreadReference, type ThreadSubject } from "@runnerbox/contracts";
import { useAtomValue } from "@effect/atom-react";
import * as Predicate from "effect/Predicate";
import { useEffect, useState } from "react";
import { draftKeyOf, type QueuedDraft, useComposerDraftStore } from "../composerDraftStore.ts";
import { answerOf } from "../lib/answer.ts";
import { queueOutcome } from "../lib/queuedDrafts.ts";
import { EMPTY_VIEW, foldThread, isReproducing, type ThreadView } from "../lib/threadView.ts";
import { appAtomRegistry } from "../rpc/atomRegistry.ts";
import { runtime } from "../runtime.ts";
import { reproduceCheckAtom, subjectThreadsAtom, threadProviderAtom } from "../state/threads.ts";
import { useActiveEnvironment } from "./useEnvironment.ts";
import { useMay } from "./useMay.ts";

type SendOptions = {
  readonly accountId?: string | undefined;
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
  readonly attachments?: ReadonlyArray<string>;
  readonly references?: ReadonlyArray<ThreadReference>;
};

const errorText = (error: unknown) => (error instanceof Error ? error.message : "That didn't work.");

// The latest thread on a subject, live, and what the dock can do with it. A subject with no thread
// gets one on the first question. A null subject is one the page doesn't know yet, as the Runners
// page before its install answers: nothing is asked or sent until it's known, so the column around
// it can stay in place instead of mounting again. `asked` is a thread on the subject a page just
// started, which is shown over any chosen before.
export function useThread(subject: ThreadSubject | null, days: number, asked: string | null = null) {
  const { environment, connection } = useActiveEnvironment();
  const environmentId = environment?.environmentId ?? "";
  const connected = connection?.status === "connected" ? connection.since : null;
  const key = subject === null ? null : subjectKey(subject);
  const draftKey = draftKeyOf(environmentId, key ?? "");

  // A session without the scope never gets a composer, so nothing is typed and kept that it can't
  // send. The server has the last word: the scopes saved at pairing can be older than it grants now.
  const may = useMay(environmentId);
  const provider = answerOf(useAtomValue(threadProviderAtom(environmentId)));
  const permitted = may(RPC_METHODS.threadsStartTurn) && !Predicate.isTagged(provider.error, "AuthorizationError");
  const enabled = provider.isSuccess && connected !== null && subject !== null;
  const threadsAtom = subjectThreadsAtom({ environmentId, subject });
  const latest = answerOf(useAtomValue(threadsAtom));
  // Set when the user starts a thread here, or asks for a fresh one (null).
  const [chosen, setChosen] = useState<{ key: string | null; id: string | null } | undefined>();
  const threadId = chosen?.key === key ? chosen.id : (latest.data?.[0]?.id ?? null);
  useEffect(() => {
    if (asked !== null) setChosen({ key, id: asked });
  }, [asked, key]);

  const [view, setView] = useState<{ id: string; value: ThreadView } | undefined>();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setError(null), [key]);
  // Following a server stream is synchronizing with something outside React.
  useEffect(() => {
    if (!enabled || threadId === null) return;
    return runtime.follow(environmentId, (client) => client["threads.subscribe"]({ id: threadId }), (event) => {
      setView((current) => ({ id: threadId, value: foldThread(current?.id === threadId ? current.value : EMPTY_VIEW, event) }));
      // A question this window queued: forget it once sent, and give it back if it won't be. Other
      // windows on the thread show it waiting, but it comes back only where it was written.
      const store = useComposerDraftStore.getState();
      const remembered = store.waiting[draftKey];
      const outcome = queueOutcome(event, remembered);
      if (outcome === "waiting" || remembered === undefined) return;
      store.forgetWaiting(draftKey);
      if (outcome === "returned") {
        store.restore(draftKey, remembered.markdown, remembered.files);
        setError(event._tag === "QueueCleared" && event.reason === "failed" ? `The waiting question couldn't start: ${event.message ?? "the server refused it."} It's back in the composer.` : event._tag === "Snapshot" ? "The server restarted before your waiting question was sent. It's back in the composer." : null);
      }
    });
  }, [enabled, environmentId, threadId, connected, draftKey]);

  const current = threadId !== null && view?.id === threadId ? view.value : EMPTY_VIEW;
  const reproducing = isReproducing(current.items);
  // Whether this thread's job can be reproduced, and whether this session may. No thread yet reads
  // no machine, which never asks.
  const reproduce = answerOf(useAtomValue(reproduceCheckAtom({ environmentId: enabled && threadId !== null ? environmentId : "", threadId: threadId ?? "" })));
  // The owner's click; the server picks the image from the job's own runner.
  const startReproduce = async (network: ReproduceNetwork) => {
    if (threadId === null) return false;
    setError(null);
    try {
      await runtime.run(environmentId, (client) => client["threads.startReproduce"]({ id: threadId, network }));
      return true;
    } catch (cause) {
      setError(errorText(cause));
      return false;
    }
  };
  const stopReproduce = () => {
    if (threadId === null) return;
    runtime.run(environmentId, (client) => client["threads.stopReproduce"]({ id: threadId })).catch((cause: unknown) => setError(errorText(cause)));
  };

  // `accountId` picks the account the turn runs as, `model` one of its harness's models, and `effort`
  // one of that model's levels; without them, the defaults. `attachments` are files this session staged, which the turn takes into the
  // thread, and `references` other threads and runs it brings in as data.
  const send = async (text: string, { accountId, model, effort, attachments = [], references = [] }: SendOptions = {}) => {
    if (subject === null) return false;
    setError(null);
    try {
      let id = threadId;
      if (id === null) {
        id = (await runtime.run(environmentId, (client) => (subject._tag === "general" ? client["threads.createChat"]() : client["threads.create"]({ subject, days })))).id;
        setChosen({ key, id });
        appAtomRegistry.refresh(threadsAtom);
      }
      const target = id;
      await runtime.run(environmentId, (client) =>
        client["threads.startTurn"]({
          id: target,
          text,
          ...(accountId ? { accountId } : {}),
          ...(model ? { model } : {}),
          ...(effort ? { effort } : {}),
          ...(attachments.length > 0 ? { attachments } : {}),
          ...(references.length > 0 ? { references } : {}),
        }),
      );
      return true;
    } catch (cause) {
      setError(errorText(cause));
      return false;
    }
  };
  // While a turn runs, a question waits to go when it ends, one per thread. `draft` is what the
  // composer held, so it comes back as it was if it isn't sent. Returns whether it's waiting or went;
  // when it's neither, the caller puts the draft back.
  const queue = async (text: string, options: SendOptions, draft: QueuedDraft) => {
    if (threadId === null) return false;
    setError(null);
    const target = threadId;
    try {
      useComposerDraftStore.getState().rememberWaiting(draftKey, draft);
      const { turnId } = await runtime.run(environmentId, (client) =>
        client["threads.queueTurn"]({
          id: target,
          text,
          ...(options.accountId ? { accountId: options.accountId } : {}),
          ...(options.model ? { model: options.model } : {}),
          ...(options.effort ? { effort: options.effort } : {}),
          ...(options.attachments && options.attachments.length > 0 ? { attachments: options.attachments } : {}),
          ...(options.references && options.references.length > 0 ? { references: options.references } : {}),
        }),
      );
      // Nothing was running by the time it arrived, so it went at once.
      if (turnId !== null) useComposerDraftStore.getState().forgetWaiting(draftKey);
      return true;
    } catch (cause) {
      useComposerDraftStore.getState().forgetWaiting(draftKey);
      setError(errorText(cause));
      return false;
    }
  };
  // Drops the waiting question; the stream brings its text back to the composer.
  const cancelQueued = () => {
    if (threadId === null) return;
    runtime.run(environmentId, (client) => client["threads.cancelQueued"]({ id: threadId })).catch((cause: unknown) => setError(errorText(cause)));
  };

  const interrupt = () => {
    if (threadId === null) return;
    runtime.run(environmentId, (client) => client["threads.interrupt"]({ id: threadId })).catch((cause: unknown) => setError(errorText(cause)));
  };

  // Removes the thread, its messages and its files, from the server. The subject then has none.
  const remove = async () => {
    if (threadId === null) return false;
    setError(null);
    try {
      await runtime.run(environmentId, (client) => client["threads.delete"]({ id: threadId }));
      setChosen({ key, id: null });
      appAtomRegistry.refresh(threadsAtom);
      return true;
    } catch (cause) {
      setError(errorText(cause));
      return false;
    }
  };

  return {
    environmentId,
    // Where the composer keeps this subject's unsent question.
    draftKey,
    // Whether the subject is known, so a question can be sent.
    ready: subject !== null,
    permitted,
    provider: provider.data,
    view: current,
    reproduce: { check: reproduce.data ?? null, running: reproducing, start: startReproduce, stop: stopReproduce },
    error,
    send,
    queue,
    cancelQueued,
    remove,
    interrupt,
    startFresh: () => setChosen({ key, id: null }),
  };
}
