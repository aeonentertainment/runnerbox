import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import { shownText } from "./shownText.ts";

// Who a Connect link belongs to: one person, or an organization whose members all reach it.

// Clerk's IDs: a prefix, then letters and digits. Nothing else, so no newline, NUL or separator
// can ride along into a key, a log or a query.
export const UserId = Schema.String.check(Schema.isPattern(/^user_[A-Za-z0-9]{1,64}$/));
export const OrgId = Schema.String.check(Schema.isPattern(/^org_[A-Za-z0-9]{1,64}$/));

export const UserOwner = Schema.Struct({ kind: Schema.Literal("user"), id: UserId });
export const OrgOwner = Schema.Struct({ kind: Schema.Literal("org"), id: OrgId });
export type OrgOwner = typeof OrgOwner.Type;
// An unknown kind is refused, so a relay can't name an owner a machine doesn't understand.
export const Owner = Schema.Union([UserOwner, OrgOwner]);
export type Owner = typeof Owner.Type;

// What a signed-in user may do on an owner's machines. The relay names it from Clerk's
// membership; the machine maps it to scopes from its own table, never from the relay.
export const ConnectRole = Schema.Literals(["member", "admin"]);
export type ConnectRole = typeof ConnectRole.Type;

// A request names an owner only when it's an organization; leaving it out means the subject's own
// link. So no request can name another person's personal owner, and this is the one way to read it.
export const ownerOrPersonal = (owner: Owner | undefined, userId: string): Owner => owner ?? { kind: "user", id: userId };

// New senders keep `cloudUserId` set to the owner's ID, for receivers a release older that read
// only it, so the two never disagree.
export const cloudUserIsOwner = Schema.makeFilter(
  (claims: { readonly cloudUserId: string; readonly owner?: Owner }) => claims.owner === undefined || claims.owner.id === claims.cloudUserId,
  { expected: "cloudUserId equal to owner.id" },
);

// A name as Clerk shows it, for pickers and lists only.
export const OwnerName = shownText(128);

// A list the apps only show, such as the machines a relay lists: an item this build can't read,
// such as one naming a role added later, is left out rather than costing the others.
export const shownItems = <S extends Schema.Codec<unknown, unknown, never, never>>(item: S) => {
  const read = Schema.decodeUnknownOption(item);
  return Schema.Array(Schema.Unknown)
    .check(Schema.isMaxLength(500))
    .pipe(
      Schema.decodeTo(
        Schema.Array(Schema.toType(item)),
        SchemaTransformation.transform<ReadonlyArray<S["Type"]>, ReadonlyArray<unknown>>({
          decode: (items) => items.flatMap((each) => Option.toArray(read(each))),
          encode: (items) => items,
        }),
      ),
    );
};

// GET /v1/owners: the signed-in user, and everyone they can link a machine to or reach one of,
// with their role there. The user's own entry is first, as an admin.
export const OwnerChoice = Schema.Struct({ owner: Owner, name: OwnerName, role: ConnectRole });
export type OwnerChoice = typeof OwnerChoice.Type;
export const OwnersResponse = Schema.Struct({ userId: UserId, owners: shownItems(OwnerChoice) });
export type OwnersResponse = typeof OwnersResponse.Type;
