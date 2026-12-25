import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { type Account, AccountError, BUILT_IN_ACCOUNT_ID, LocalAccountServer, ProviderDriver, type ProviderAccount, type SaveAccount } from "@runnerbox/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { writeFileAtomic } from "../config/atomicWrite.ts";
import * as ServerPaths from "../config/ServerPaths.ts";
import { Drivers } from "../threads/provider/Drivers.ts";
import { type Driver, HARNESSES } from "../threads/provider/harnesses.ts";
import { originOf } from "../threads/provider/local/address.ts";
import { expandLoginHome } from "../threads/provider/loginHome.ts";
import type { TurnAccount } from "../threads/provider/ProviderAdapter.ts";

// The accounts agent turns can run as, owner-only under `.server`. Claude's are in `accounts.json`,
// as older servers read it; Codex's are in `provider-accounts.json`, which they don't read, so going
// back to an older server hides them and loses nothing. Local models' are in `local-accounts.json`:
// servers that read `provider-accounts.json` refuse a driver they don't know, so a local account
// there would hide every Codex account after a downgrade, and no older server reads this file at
// all. Each file is read whole and written only when it changed. A key is written here and
// read back only to start a turn with it: it's never returned over RPC, logged, or put in a
// thread's log, and clients see only its last four characters.

const OtherDriver = Schema.Literals(["codex"]);
const stored = <D extends Schema.Top>(driver: D) =>
  Schema.Struct({ id: Schema.String, driver, label: Schema.String, model: Schema.NullOr(Schema.String), apiKey: Schema.NullOr(Schema.String) });
// `home`: the owner's own login folder, as typed, when the account uses one: a Codex home rather
// than Runnerbox's own, or a Claude config folder rather than the machine's default login.
const home = { home: Schema.optionalKey(Schema.NullOr(Schema.String)) };
const ClaudeAccount = Schema.Struct({ ...stored(ProviderDriver).fields, ...home });
const OtherAccount = Schema.Struct({ ...stored(OtherDriver).fields, ...home });
// `model` is always `local.model`, kept beside it so every account reads alike.
const LocalAccount = Schema.Struct({ ...stored(Schema.Literal("local")).fields, local: LocalAccountServer });
type StoredAccount = typeof ClaudeAccount.Type | typeof OtherAccount.Type | typeof LocalAccount.Type;

const AccountsFile = Schema.Struct({
  v: Schema.Literal(1),
  // Any account's ID, in either file. An older server that can't find it uses the built-in one.
  defaultId: Schema.String,
  // The built-in subscription account isn't stored, but its model can be changed.
  builtInModel: Schema.NullOr(Schema.String),
  accounts: Schema.Array(ClaudeAccount),
});
type AccountsFile = typeof AccountsFile.Type;
const OthersFile = Schema.Struct({ v: Schema.Literal(1), accounts: Schema.Array(OtherAccount) });
type OthersFile = typeof OthersFile.Type;
const decodeFile = Schema.decodeUnknownEffect(Schema.fromJsonString(AccountsFile));
const decodeOthers = Schema.decodeUnknownEffect(Schema.fromJsonString(OthersFile));
const LocalFile = Schema.Struct({ v: Schema.Literal(1), accounts: Schema.Array(LocalAccount) });
type LocalFile = typeof LocalFile.Type;
const decodeLocal = Schema.decodeUnknownEffect(Schema.fromJsonString(LocalFile));
const EMPTY: AccountsFile = { v: 1, defaultId: BUILT_IN_ACCOUNT_ID, builtInModel: null, accounts: [] };
const NO_OTHERS: OthersFile = { v: 1, accounts: [] };
const NO_LOCAL: LocalFile = { v: 1, accounts: [] };
type Files = { readonly claude: AccountsFile; readonly others: OthersFile; readonly local: LocalFile };

const builtIn = (file: AccountsFile): typeof ClaudeAccount.Type => ({ id: BUILT_IN_ACCOUNT_ID, driver: "claude", label: "Claude, subscription", model: file.builtInModel, apiKey: null });
// The account a turn resolves to: the given ID, or the default, which falls back to the built-in
// when the default was removed or its driver doesn't run here, unless it was a local model's.
// Local models' IDs say so, so a default that's gone is known to have been one.
export const LOCAL_ID_PREFIX = "local-";
export type ResolvedAccount = TurnAccount & { readonly id: string; readonly driver: Driver };
const homeOf = (account: StoredAccount) => ("home" in account ? (account.home ?? null) : null);
const localOf = (account: StoredAccount) => ("local" in account ? account.local : undefined);
// Adds an account, or changes one when `id` is given, on any driver the store keeps. A local
// model's account needs `local`, and runs on its model.
export type SaveInput = { readonly id?: string; readonly driver: Driver; readonly label: string; readonly model: string | null; readonly apiKey?: string; readonly home?: string | null; readonly local?: LocalAccountServer };

export class AccountStore extends Context.Service<
  AccountStore,
  {
    // Claude's accounts, as `accounts.list` gives them to older apps.
    readonly list: Effect.Effect<ReadonlyArray<Account>, AccountError>;
    // Every driver's.
    readonly listAll: Effect.Effect<ReadonlyArray<ProviderAccount>, AccountError>;
    // `accounts.save`, which only ever names Claude.
    readonly save: (input: SaveAccount) => Effect.Effect<Account, AccountError>;
    readonly saveAny: (input: SaveInput) => Effect.Effect<ProviderAccount, AccountError>;
    readonly remove: (id: string) => Effect.Effect<void, AccountError>;
    readonly setDefault: (id: string) => Effect.Effect<void, AccountError>;
    readonly resolve: (id: string | undefined) => Effect.Effect<ResolvedAccount, AccountError>;
  }
>()("runnerbox/server/accounts/AccountStore") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { serverDir } = yield* ServerPaths.ServerPaths;
  const drivers = yield* Drivers;
  const claudePath = join(serverDir, "accounts.json");
  const othersPath = join(serverDir, "provider-accounts.json");
  const localPath = join(serverDir, "local-accounts.json");
  const lock = yield* Semaphore.make(1);
  const unreadable = () => new AccountError({ reason: "unreadable" });

  const readText = (path: string) =>
    fs.readFileString(path).pipe(Effect.catchTag("PlatformError", (error) => (error.reason._tag === "NotFound" ? Effect.succeed(null) : Effect.fail(error))));
  const read = Effect.all({
    claude: readText(claudePath).pipe(Effect.flatMap((text) => (text === null ? Effect.succeed(EMPTY) : decodeFile(text)))),
    others: readText(othersPath).pipe(Effect.flatMap((text) => (text === null ? Effect.succeed(NO_OTHERS) : decodeOthers(text)))),
    local: readText(localPath).pipe(Effect.flatMap((text) => (text === null ? Effect.succeed(NO_LOCAL) : decodeLocal(text)))),
  }).pipe(Effect.mapError(unreadable));
  // Only a file that changed is written, so Claude-only servers never create the second file.
  const write = (before: Files, after: Files) =>
    fs.makeDirectory(serverDir, { recursive: true, mode: 0o700 }).pipe(
      Effect.andThen(before.claude === after.claude ? Effect.void : writeFileAtomic(fs, claudePath, `${JSON.stringify(after.claude, null, 2)}\n`)),
      Effect.andThen(before.others === after.others ? Effect.void : writeFileAtomic(fs, othersPath, `${JSON.stringify(after.others, null, 2)}\n`)),
      Effect.andThen(before.local === after.local ? Effect.void : writeFileAtomic(fs, localPath, `${JSON.stringify(after.local, null, 2)}\n`)),
      Effect.mapError(unreadable),
    );
  const update = <A>(change: (files: Files) => Effect.Effect<readonly [Files, A], AccountError>) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const before = yield* read;
        const [after, result] = yield* change(before);
        yield* write(before, after);
        return result;
      }),
    );

  // A key on a driver that takes none, such as one saved before Codex refused keys, is never used,
  // listed or kept: the account reads as signed in on the machine, and saving it drops the key.
  const keyOf = (account: StoredAccount) => (HARNESSES[account.driver].acceptsKeys ? account.apiKey : null);
  // The home the CLI runs from for this account: the owner's, made absolute, or null for Runnerbox's.
  const loginHome = (account: StoredAccount) => {
    const home = homeOf(account);
    return home === null || !HARNESSES[account.driver].ownerLogin ? null : expandLoginHome(home);
  };
  const claudeAccounts = (file: AccountsFile) => [builtIn(file), ...file.accounts];
  const all = (files: Files): ReadonlyArray<StoredAccount> => [...claudeAccounts(files.claude), ...files.others.accounts, ...files.local.accounts];
  // The default the owner set, unless it was removed or its driver doesn't run here: then the
  // built-in one, so a Codex default on a server without Codex doesn't stop every thread. A local
  // model's default that's gone is never replaced by Claude: there's no default, and a turn that
  // needs one is refused, since the owner chose that nothing leave their hardware.
  const defaultOf = (files: Files) => {
    const set = all(files).find((account) => account.id === files.claude.defaultId);
    if (set !== undefined && drivers.running.includes(set.driver)) return set;
    return set === undefined && files.claude.defaultId.startsWith(LOCAL_ID_PREFIX) ? null : builtIn(files.claude);
  };
  const view = Effect.fn("AccountStore.view")(function* (files: Files, account: StoredAccount) {
    const local = localOf(account);
    return {
      id: account.id,
      driver: account.driver,
      label: account.label,
      model: account.model,
      billing: keyOf(account) === null ? ("subscription" as const) : ("api_key" as const),
      keyLast4: keyOf(account)?.slice(-4) ?? null,
      isDefault: account.id === defaultOf(files)?.id,
      builtIn: account.id === BUILT_IN_ACCOUNT_ID,
      status: yield* drivers.get(account.driver).status({ hasKey: keyOf(account) !== null, home: loginHome(account), ...(local === undefined ? {} : { local: { server: local, apiKey: keyOf(account) } }) }),
      ...(homeOf(account) === null ? {} : { home: homeOf(account) }),
      ...(local === undefined ? {} : { local }),
    };
  });

  const list = Effect.gen(function* () {
    const files = yield* read;
    return yield* Effect.forEach(claudeAccounts(files.claude), (account) => view(files, account).pipe(Effect.map((viewed) => ({ ...viewed, driver: account.driver }))));
  });
  const listAll = Effect.gen(function* () {
    const files = yield* read;
    return yield* Effect.forEach(all(files), (account) => view(files, account));
  });

  const newId = () => `account-${randomBytes(4).toString("hex")}`;
  const saveAny = Effect.fn("AccountStore.saveAny")(function* (input: SaveInput) {
    const saved = yield* update((files): Effect.Effect<readonly [Files, StoredAccount], AccountError> => {
      if (input.id === BUILT_IN_ACCOUNT_ID) {
        if (input.apiKey !== undefined || typeof input.home === "string" || input.driver !== "claude") return Effect.fail(new AccountError({ reason: "built_in" }));
        const claude = { ...files.claude, builtInModel: input.model };
        return Effect.succeed([{ ...files, claude }, builtIn(claude)] as const);
      }
      // An account keeps its driver: an ID on another driver's list isn't found.
      if (input.driver === "claude") {
        const existing = input.id === undefined ? undefined : files.claude.accounts.find((account) => account.id === input.id);
        if (input.id !== undefined && !existing) return Effect.fail(new AccountError({ reason: "not_found" }));
        const account = {
          id: existing?.id ?? newId(),
          driver: input.driver,
          label: input.label,
          model: input.model,
          apiKey: input.apiKey ?? existing?.apiKey ?? null,
          home: input.home === undefined ? (existing?.home ?? null) : input.home,
        };
        const accounts = existing ? files.claude.accounts.map((each) => (each.id === account.id ? account : each)) : [...files.claude.accounts, account];
        return Effect.succeed([{ ...files, claude: { ...files.claude, accounts } }, account] as const);
      }
      if (input.driver === "local") {
        const existing = input.id === undefined ? undefined : files.local.accounts.find((account) => account.id === input.id);
        if (input.id !== undefined && !existing) return Effect.fail(new AccountError({ reason: "not_found" }));
        const local = input.local ?? existing?.local;
        if (local === undefined) return Effect.fail(new AccountError({ reason: "no_server" }));
        // A stored key goes only to the server it was saved for: a new address needs it typed again.
        const kept = existing !== undefined && originOf(existing.local.url) === originOf(local.url) ? existing.apiKey : null;
        const account = { id: existing?.id ?? `${LOCAL_ID_PREFIX}${randomBytes(4).toString("hex")}`, driver: "local" as const, label: input.label, model: local.model, apiKey: input.apiKey ?? kept, local };
        const accounts = existing ? files.local.accounts.map((each) => (each.id === account.id ? account : each)) : [...files.local.accounts, account];
        return Effect.succeed([{ ...files, local: { ...files.local, accounts } }, account] as const);
      }
      const existing = input.id === undefined ? undefined : files.others.accounts.find((account) => account.id === input.id && account.driver === input.driver);
      if (input.id !== undefined && !existing) return Effect.fail(new AccountError({ reason: "not_found" }));
      const account = {
        id: existing?.id ?? newId(),
        driver: input.driver,
        label: input.label,
        model: input.model,
        apiKey: HARNESSES[input.driver].acceptsKeys ? (input.apiKey ?? existing?.apiKey ?? null) : null,
        home: input.home === undefined ? (existing?.home ?? null) : input.home,
      };
      const accounts = existing ? files.others.accounts.map((each) => (each.id === account.id ? account : each)) : [...files.others.accounts, account];
      return Effect.succeed([{ ...files, others: { ...files.others, accounts } }, account] as const);
    });
    return yield* view(yield* read, saved);
  });

  const save = (input: SaveAccount) => saveAny(input).pipe(Effect.map((account) => ({ ...account, driver: input.driver })));

  const remove = Effect.fn("AccountStore.remove")(function* (id: string) {
    yield* update((files) => {
      if (id === BUILT_IN_ACCOUNT_ID) return Effect.fail(new AccountError({ reason: "built_in" }));
      if (!all(files).some((account) => account.id === id)) return Effect.fail(new AccountError({ reason: "not_found" }));
      // A removed local default stays the default, gone, so nothing moves to Claude until the
      // owner picks another; any other removed default hands over to the built-in account.
      const claude = {
        ...files.claude,
        accounts: files.claude.accounts.filter((account) => account.id !== id),
        defaultId: files.claude.defaultId === id && !id.startsWith(LOCAL_ID_PREFIX) ? BUILT_IN_ACCOUNT_ID : files.claude.defaultId,
      };
      const others = files.others.accounts.some((account) => account.id === id) ? { ...files.others, accounts: files.others.accounts.filter((account) => account.id !== id) } : files.others;
      const local = files.local.accounts.some((account) => account.id === id) ? { ...files.local, accounts: files.local.accounts.filter((account) => account.id !== id) } : files.local;
      return Effect.succeed([{ claude, others, local }, undefined] as const);
    });
  });

  const setDefault = Effect.fn("AccountStore.setDefault")(function* (id: string) {
    yield* update((files) =>
      all(files).some((account) => account.id === id)
        ? Effect.succeed([{ ...files, claude: { ...files.claude, defaultId: id } }, undefined] as const)
        : Effect.fail(new AccountError({ reason: "not_found" })),
    );
  });

  const resolve = Effect.fn("AccountStore.resolve")(function* (id: string | undefined) {
    const files = yield* read;
    const accounts = all(files);
    const found = id === undefined ? defaultOf(files) : accounts.find((account) => account.id === id);
    if (!found) return yield* new AccountError({ reason: "not_found" });
    const local = localOf(found);
    return { id: found.id, driver: found.driver, label: found.label, model: found.model, apiKey: keyOf(found), home: loginHome(found), ...(local === undefined ? {} : { local }) } satisfies ResolvedAccount;
  });

  return AccountStore.of({ list, listAll, save, saveAny, remove, setDefault, resolve });
});

export const layer = Layer.effect(AccountStore, make);
