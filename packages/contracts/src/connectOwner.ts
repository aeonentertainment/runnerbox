import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

// Who a Connect link belongs to: one person, or an organization whose members all reach it. An
// unknown kind is refused, so a relay can't name an owner a machine doesn't understand.
export const OwnerKind = Schema.Literals(["user", "org"]);
export type OwnerKind = typeof OwnerKind.Type;

export const Owner = Schema.Struct({ kind: OwnerKind, id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)) });
export type Owner = typeof Owner.Type;

// What a signed-in user may do on an owner's machines. The relay names it from Clerk's
// membership; the machine maps it to scopes from its own table, never from the relay.
export const ConnectRole = Schema.Literals(["member", "admin"]);
export type ConnectRole = typeof ConnectRole.Type;

// Payloads from before owners name only the user, and read as that user's personal owner.
export const ownerOrPersonal = (owner: Owner | undefined, userId: string): Owner => owner ?? { kind: "user", id: userId };

// New senders keep `cloudUserId` set to the owner's ID, for receivers a release older that read
// only it, so the two never disagree.
export const cloudUserIsOwner = Schema.makeFilter(
  (claims: { readonly cloudUserId: string; readonly owner?: Owner }) => claims.owner === undefined || claims.owner.id === claims.cloudUserId,
  { expected: "cloudUserId equal to owner.id" },
);

// An owner in a query string, as `user:<id>` or `org:<id>`, for requests that have no body.
export const OwnerParam = Schema.TemplateLiteralParser([OwnerKind, ":", Owner.fields.id]).pipe(
  Schema.decodeTo(
    Owner,
    SchemaTransformation.transform({
      decode: ([kind, , id]) => ({ kind, id }),
      encode: ({ kind, id }) => [kind, ":", id] as const,
    }),
  ),
);

// GET /v1/owners: the signed-in user, and everyone they can link a machine to or reach one of,
// with their role there. The user's own entry is first, as an admin.
export const OwnerChoice = Schema.Struct({ ...Owner.fields, name: Schema.String, role: ConnectRole });
export type OwnerChoice = typeof OwnerChoice.Type;
export const OwnersResponse = Schema.Struct({ userId: Schema.String, owners: Schema.Array(OwnerChoice) });
export type OwnersResponse = typeof OwnersResponse.Type;
