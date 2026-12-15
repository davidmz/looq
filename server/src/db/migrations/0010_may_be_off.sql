-- A host that is often switched off on purpose (a home computer): going down and coming back are
-- journaled but never queued for notification.
ALTER TABLE hosts ADD COLUMN may_be_off INTEGER NOT NULL DEFAULT 0;
