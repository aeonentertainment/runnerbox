import type { AuthScope, ConnectRole, MintResponsePayload } from "@runnerbox/contracts";
import type { Access } from "./ownerAccess.ts";

// Whether a machine's signed mint answer granted what the relay asked for and no more: for the
// member who asked, through the owner asked about, at a role no higher than theirs, with scopes
// inside that role's ceiling. The machine maps role to scopes from its own table; this is the
// relay's check that it did, so a machine granting more than a role allows is refused, not passed on.
// A machine older than owners says none of this and grants its linked person reading, which only a
// personal link can come from.

const ROLE_CEILING: Record<ConnectRole, ReadonlyArray<AuthScope>> = {
  member: ["history:read", "runners:read"],
  admin: ["history:read", "runners:read", "reviews:configure"],
};
const RANK: Record<ConnectRole, number> = { member: 0, admin: 1 };

export function grantFits(signed: typeof MintResponsePayload.Type, asked: Access & { memberId: string }) {
  const { memberId, owner, role, scopes } = signed;
  if (memberId === undefined && owner === undefined && role === undefined && scopes === undefined) return asked.owner.kind === "user";
  if (memberId !== asked.memberId || role === undefined || scopes === undefined) return false;
  if (asked.owner.kind === "org" ? owner?.id !== asked.owner.id : owner !== undefined) return false;
  const ceiling: ReadonlyArray<string> = ROLE_CEILING[role];
  return RANK[role] <= RANK[asked.role] && scopes.every((scope) => ceiling.includes(scope));
}
