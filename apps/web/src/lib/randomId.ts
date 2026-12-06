// A random id: 32 hex characters, for naming things apart, never as a secret. `crypto.randomUUID`
// needs a secure context, which the desktop app's page isn't, while `getRandomValues` works on every page.
export const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
