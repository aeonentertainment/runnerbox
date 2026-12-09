-- The operator's cap for one owner, a person's or an organization's Clerk ID. A row is that owner's
-- exact cap, 0 included, in place of the default and any paid plan, and no plan is asked for an
-- owner that has one. Only the operator writes it, with `wrangler d1 execute`; no route reads or
-- writes it. The check refuses text and fractions, which SQLite would otherwise store as they are:
-- text compares above every number, so the cap would never be reached.
CREATE TABLE link_limits (
  owner_id TEXT PRIMARY KEY,
  max_links INTEGER NOT NULL CHECK (typeof(max_links) = 'integer' AND max_links >= 0)
);
