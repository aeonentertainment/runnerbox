import type { ProviderAccount } from "@runnerbox/contracts";

// A local model's account signs in nowhere: it has a server, and maybe that server's key.
export const billingWords = (account: ProviderAccount) =>
  account.billing === "api_key" ? `Key ending ${account.keyLast4}` : account.local ? (account.local.lan ? `On your network at ${account.local.url}` : `On this machine at ${account.local.url}`) : account.home ? `Your login in ${account.home}` : "Login on this machine";
export const statusWords = (account: ProviderAccount) => (!account.status.available ? "Not ready" : account.local ? "Ready" : account.billing === "api_key" ? "Key set" : "Signed in");
