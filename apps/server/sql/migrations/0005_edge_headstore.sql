-- Edge signed in with a Head Store account: it stays at one counter of the branch (chosen on the Edge page, or the
-- only counter), and serves every CS working there. id: names the sign-in on the page without showing its token.
ALTER TABLE edge_logins ADD COLUMN IF NOT EXISTS id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE edge_logins ADD COLUMN IF NOT EXISTS counter_id uuid REFERENCES counters(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS edge_logins_id_idx ON edge_logins (id);
