-- Notifications reach everyone who sees a host unless they mute it (ARCHITECTURE §9.3): there is
-- nothing to subscribe to any more. Opt-ins are gone with the table, mutes stay.
DROP TABLE subscriptions;
