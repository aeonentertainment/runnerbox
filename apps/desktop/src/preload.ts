import type { ClientPlatform, UpdateState } from "@runnerbox/client-runtime";
import { contextBridge, ipcRenderer } from "electron";
import { CHANNELS } from "./ipc/channels.ts";

// Electron wraps a failure in main as "Error invoking remote method '<channel>': Error: <message>",
// so the message the user needs is unwrapped.
const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> =>
  ipcRenderer.invoke(channel, ...args).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(message.replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, ""));
  });

// The relay the build named in RUNNERBOX_RELAY_URL as an https origin, or null; scripts/build.ts
// checks it and defines it.
declare const RUNNERBOX_DEFAULT_RELAY: string | null;

// The one bridge the renderer gets. It runs sandboxed, so it only forwards calls to main, which
// checks every argument.
const bridge: ClientPlatform = {
  catalog: {
    list: () => invoke(CHANNELS.catalogList),
    save: (environment) => invoke(CHANNELS.catalogSave, environment),
    remove: (environmentId) => invoke(CHANNELS.catalogRemove, environmentId),
    canSaveTokens: () => invoke(CHANNELS.catalogCanSaveTokens),
  },
  connect: {
    status: () => invoke(CHANNELS.connectStatus),
    signIn: (relayUrl) => invoke(CHANNELS.connectSignIn, relayUrl),
    ...(RUNNERBOX_DEFAULT_RELAY === null ? {} : { defaultRelayUrl: RUNNERBOX_DEFAULT_RELAY }),
    signOut: () => invoke(CHANNELS.connectSignOut),
    environments: () => invoke(CHANNELS.connectEnvironments),
    owners: () => invoke(CHANNELS.connectOwners),
    linkUsage: (owner) => invoke(CHANNELS.connectLinkUsage, owner),
    plansUrl: () => invoke(CHANNELS.connectPlansUrl),
    openPlans: () => invoke(CHANNELS.connectOpenPlans),
    alertDestinations: () => invoke(CHANNELS.connectAlertDestinations),
    connectSlack: () => invoke(CHANNELS.connectSlack),
    disconnectSlack: () => invoke(CHANNELS.connectDisconnectSlack),
    requestCredential: (environmentId, thumbprint, owner) => invoke(CHANNELS.connectRequestCredential, environmentId, thumbprint, owner),
    createProofKey: () => invoke(CHANNELS.connectCreateProofKey),
    prove: (keyId, request) => invoke(CHANNELS.connectProve, keyId, request),
  },
  ssh: {
    openTunnel: (route) => invoke(CHANNELS.sshOpenTunnel, route),
    closeTunnel: (route) => invoke(CHANNELS.sshCloseTunnel, route),
    fetchPairingCode: (route) => invoke(CHANNELS.sshFetchPairingCode, route),
    configHosts: () => invoke(CHANNELS.sshConfigHosts),
    // Main browses only between a start and a stop, so it stops when the page stops listening.
    browseNetwork: (listener) => {
      const handler = (_event: unknown, hosts: ReadonlyArray<string>) => listener(hosts);
      ipcRenderer.on(CHANNELS.networkHosts, handler);
      void invoke(CHANNELS.networkBrowseStart).catch(() => undefined);
      return () => {
        ipcRenderer.removeListener(CHANNELS.networkHosts, handler);
        void invoke(CHANNELS.networkBrowseStop).catch(() => undefined);
      };
    },
  },
  updates: {
    state: () => invoke(CHANNELS.updatesGetState),
    subscribe: (listener) => {
      const handler = (_event: unknown, state: UpdateState) => listener(state);
      ipcRenderer.on(CHANNELS.updatesState, handler);
      return () => void ipcRenderer.removeListener(CHANNELS.updatesState, handler);
    },
    setChannel: (channel) => invoke(CHANNELS.updatesSetChannel, channel),
    check: () => invoke(CHANNELS.updatesCheck),
    install: () => invoke(CHANNELS.updatesInstall),
  },
  writeClipboard: (text) => invoke(CHANNELS.clipboardWrite, text),
};

contextBridge.exposeInMainWorld("runnerbox", bridge);
