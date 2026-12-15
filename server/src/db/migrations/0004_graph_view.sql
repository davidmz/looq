-- Forgetting graphs and versions of threshold overrides (ARCHITECTURE §8.5, §3.5).

-- last_seen at the moment an admin forgot the graph: hidden until a newer sample arrives
ALTER TABLE graphs ADD COLUMN forgotten INTEGER;

-- bumped by threshold overrides only (If-Match), not by descriptions from the agent
ALTER TABLE series ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
