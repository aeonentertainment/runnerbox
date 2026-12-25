import * as Schema from "effect/Schema";
import { Account, HarnessModel, ModelEfforts, SaveAccount } from "./accounts.ts";
import { LocalAccountServer } from "./localModels.ts";
import { ProviderStatus } from "./threads.ts";

// What `providers.*` send: each driver this server runs, with its status, models and accounts,
// after T3 Code's provider instances. A driver travels as an open ID, not the `ProviderDriver`
// literal `accounts.*` use, so an app keeps reading a server that knows a driver it doesn't. The
// server still runs only the drivers it was built with, and refuses any other on save.

export const DriverId = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,31}$/));

// Where the owner's own CLI login lives, as typed: `~/.codex` or an absolute path. Without it, an
// account uses Runnerbox's own home for that CLI. The server only points the CLI at it.
export const LoginHome = Schema.String.check(Schema.isPattern(/^(~|~\/[^\n\0]{1,500}|\/[^\n\0]{1,500})$/));

// `local`: on a local model's account, the server and model it runs on, and the context it runs with.
export const ProviderAccount = Schema.Struct({ ...Account.fields, driver: DriverId, home: Schema.optionalKey(Schema.NullOr(LoginHome)), local: Schema.optionalKey(LocalAccountServer) });
export type ProviderAccount = typeof ProviderAccount.Type;

export const Provider = Schema.Struct({
  driver: DriverId,
  label: Schema.String,
  // Ready when any of its accounts can run turns; otherwise the first account's fix.
  status: ProviderStatus,
  models: Schema.Array(HarnessModel),
  // The effort levels of the model a turn runs on when it names none, when the server knows them.
  efforts: Schema.optionalKey(ModelEfforts),
  accounts: Schema.Array(ProviderAccount),
  // Whether an account here may have an API key, or only use the machine's sign-in. Servers from
  // before it allow keys.
  acceptsKeys: Schema.optionalKey(Schema.Boolean),
  // Whether an account here may use the owner's own CLI login by its home. Servers from before it don't offer that.
  ownerLogin: Schema.optionalKey(Schema.Boolean),
});
export type Provider = typeof Provider.Type;

// A local model's account needs `local`, and its model is `local.model`, as those names don't fit `ModelName`.
export const SaveProviderAccount = Schema.Struct({ ...SaveAccount.fields, driver: DriverId, home: Schema.optionalKey(Schema.NullOr(LoginHome)), local: Schema.optionalKey(LocalAccountServer) });
export type SaveProviderAccount = typeof SaveProviderAccount.Type;
