-- <f>.max from the plugin (ARCHITECTURE §3.3): a number as text, or the id of another field of the
-- graph; NULL = none (a stacked graph still has the sum of its stack).
ALTER TABLE series ADD COLUMN max_spec TEXT;
