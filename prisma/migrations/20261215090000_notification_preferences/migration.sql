-- Notification preferences (per channel and category) and "delivered" chat receipts.
ALTER TABLE "users" ADD COLUMN "notification_prefs" JSONB NOT NULL DEFAULT '{}';
ALTER TABLE "conversation_participants" ADD COLUMN "last_delivered_at" TIMESTAMPTZ(3);
