// The Clerk session the hosted app signs in with. The platform is chosen before React and Clerk
// start, so it reads the session through here, and `clerkBridge.ts` sets it while Clerk has an
// active session and clears it when that session ends.
export type HostedSession = {
  // A short-lived Clerk JWT for the relay, or null while signed out.
  readonly getToken: () => Promise<string | null>;
  readonly signOut: () => Promise<void>;
};

let current: HostedSession | null = null;

export const setHostedSession = (session: HostedSession | null) => {
  current = session;
};

export const hostedSession: HostedSession = {
  getToken: () => current?.getToken() ?? Promise.resolve(null),
  signOut: () => current?.signOut() ?? Promise.resolve(),
};
