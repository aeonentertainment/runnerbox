// FREE_LINK_CEILING: how many links the relay may hold in all before it stops making new free ones.
// Sign-up is public, so the per-owner cap bounds no total, and the operator's Cloudflare account
// limits tunnels and the zone DNS records. It counts every link, paid ones too: a link doesn't
// record what allowed it. Unset or blank means no ceiling.

// A whole number above zero. Anything else throws, so a typo stops the relay at start instead of
// quietly leaving the total unbounded.
export function freeLinkCeiling(value: string | undefined): number | undefined {
  const trimmed = (value ?? "").trim();
  if (trimmed === "") return undefined;
  if (!/^[1-9]\d*$/.test(trimmed)) throw new Error(`FREE_LINK_CEILING: "${trimmed}" isn't a whole number above 0.`);
  const ceiling = Number(trimmed);
  if (!Number.isSafeInteger(ceiling)) throw new Error(`FREE_LINK_CEILING: "${trimmed}" is too large to count exactly.`);
  return ceiling;
}

// The sweep's report, so the operator sees the total near the ceiling before free owners are refused.
// `total` is null when the count failed, so a failed count never stops the sweep's real work.
export type LinkTotals = { total: number | null; ceiling: number | null; nearCeiling: boolean };

const NEAR_PERCENT = 80;

export const linkTotals = (total: number | null, ceiling: number | undefined): LinkTotals => ({
  total,
  ceiling: ceiling ?? null,
  nearCeiling: total !== null && ceiling !== undefined && total * 100 >= ceiling * NEAR_PERCENT,
});
