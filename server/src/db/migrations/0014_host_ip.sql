-- Last IP address seen from the agent and an optional manual override.
ALTER TABLE hosts ADD COLUMN ip TEXT;
ALTER TABLE hosts ADD COLUMN ip_override TEXT;
