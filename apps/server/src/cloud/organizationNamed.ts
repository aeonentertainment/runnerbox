import type { OrgOwner } from "@runnerbox/contracts";

// The organization `link --org` names, by ID or by name, among those the user is an admin of.
// Names aren't unique, so a name that fits more than one picks none and lists them by ID.
export const organizationNamed = (administered: ReadonlyArray<{ readonly owner: OrgOwner; readonly name: string }>, org: string): OrgOwner => {
  const byId = administered.find((choice) => choice.owner.id === org);
  const named = byId === undefined ? administered.filter((choice) => choice.name === org) : [byId];
  const [only, ...more] = named;
  if (only === undefined) throw new Error(`You aren't an admin of an organization named ${org} on this relay.`);
  if (more.length > 0) throw new Error(`More than one organization you're an admin of is named ${org}. Pass one's ID with --org:\n${named.map((choice) => `  ${choice.name} (${choice.owner.id})`).join("\n")}`);
  return only.owner;
};
