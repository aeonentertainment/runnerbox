// PLANS_URL: the page where the relay's plans are sold, which `/v1/config` names so a client can
// show it to someone at their link cap. Unset or blank means none.

// Only an https URL a client will take (ShownUrl, up to 2,048 characters, with no username or
// password, which can make a link read as a host it doesn't go to). Anything else throws, as
// PLAN_LINK_LIMITS and FREE_LINK_CEILING do, so a typo stops every request and the scheduled sweep
// instead of quietly pointing people nowhere, or making clients refuse the whole config.
export function plansUrl(value: string | undefined): string | undefined {
  const trimmed = (value ?? "").trim();
  if (trimmed === "") return undefined;
  const url = URL.parse(trimmed);
  if (url?.protocol !== "https:" || url.href.length > 2048) throw new Error(`PLANS_URL: "${trimmed}" isn't an https URL.`);
  if (url.username !== "" || url.password !== "") throw new Error(`PLANS_URL: "${trimmed}" has a username or password.`);
  return url.href;
}
