// The Clerk session the hosted app signs in with. The platform is chosen before React and Clerk
// start, so it reads the session through here, and the sign-in shell sets it once Clerk has
// loaded and clears it on sign-out.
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
