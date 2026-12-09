-- The operator's cap for one owner, a person's or an organization's Clerk ID. A row is that owner's
-- exact cap, 0 included, in place of the default and any paid plan, and no plan is asked for an
-- owner that has one. Only the operator writes it, with `wrangler d1 execute`; no route reads or
-- writes it.
CREATE TABLE link_limits (
  owner_id TEXT PRIMARY KEY,
  max_links INTEGER NOT NULL CHECK (max_links >= 0)
);
