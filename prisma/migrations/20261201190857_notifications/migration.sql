-- AlterTable
ALTER TABLE "device_tokens" ADD COLUMN     "web_push_keys" JSONB;

-- AlterTable
ALTER TABLE "loans" ADD COLUMN     "return_reminder_sent_at" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "email_notifications" BOOLEAN NOT NULL DEFAULT true;
