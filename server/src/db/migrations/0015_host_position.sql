-- Display order of hosts within a group (or among ungrouped hosts).
ALTER TABLE hosts ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
