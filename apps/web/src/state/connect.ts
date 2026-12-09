import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";
import { runtime } from "../runtime.ts";

// Runnerbox Connect's sign-in on this device and the environments linked to its account, from the
// desktop app's bridge or the hosted page's own sign-in. A plain browser has neither, and reads
// them as never answering.

// Whether this device is signed in to a relay, and which. A failure keeps its own error, whose
// message the Connect row shows.
export const connectStatusAtom = Atom.make(() => {
  const connect = runtime.connect;
  return connect === undefined ? Effect.never : Effect.tryPromise({ try: () => connect.status(), catch: (cause) => cause });
});

// Asks the signed-in account's relay, again with every new sign-in status.
const whileSignedIn = <A>(ask: (connect: NonNullable<typeof runtime.connect>, relayUrl: string | null) => Promise<A>) =>
  Atom.make((get) => {
    const connect = runtime.connect;
    const status = get(connectStatusAtom);
    return connect === undefined || status._tag !== "Success" || !status.value.signedIn ? Effect.never : Effect.tryPromise(() => ask(connect, status.value.relayUrl));
  });

// The environments linked to the signed-in account: their own and their organizations'. Where the
// platform follows this list, a route it no longer holds is forgotten as it's read. A forget that
// fails, as when another tab of the hosted app forgot the environment first, doesn't fail the list:
// the environment is off this tab's list by then.
export const linkedEnvironmentsAtom = whileSignedIn(async (connect, relayUrl) => {
  const listed = await connect.environments();
  if (relayUrl !== null) await runtime.forgetUnlisted(listed, relayUrl).catch(() => undefined);
  return listed;
});

// The account and its organizations, for each link's owner's name and the account's role there.
export const connectOwnersAtom = whileSignedIn((connect) => connect.owners());

// How many links an owner holds against its cap, the person's own for null, or null from an older
// relay. Asked when a meter first shows and with every new sign-in status, never on a timer: the
// relay shares a small allowance per owner among all its members.
export const linkUsageAtom = Atom.family((organizationId: string | null) =>
  whileSignedIn((connect) => connect.linkUsage?.(organizationId === null ? undefined : { kind: "org", id: organizationId }) ?? Promise.resolve(null)),
);

// Where the relay sells plans, on the desktop app. The hosted page offers Clerk's Billing instead.
export const plansUrlAtom = whileSignedIn((connect) => connect.plansUrl?.() ?? Promise.resolve(null));

// Where the signed-in account's alerts go beyond the app.
export const alertDestinationsAtom = Atom.make((get) => {
  const connect = runtime.connect;
  const status = get(connectStatusAtom);
  const ask = connect?.alertDestinations;
  return ask === undefined || status._tag !== "Success" || !status.value.signedIn ? Effect.never : Effect.tryPromise(() => ask());
});
