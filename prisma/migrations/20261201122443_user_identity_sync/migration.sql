-- AlterTable
ALTER TABLE "users" ADD COLUMN     "identity_synced_at" TIMESTAMPTZ(3),
ALTER COLUMN "email" DROP NOT NULL;

-- Hand-written: every live account needs a way to be contacted.
-- Deleted (anonymized) accounts are exempt.
ALTER TABLE "users"
  ADD CONSTRAINT "users_contact_chk" CHECK ("email" IS NOT NULL OR "phone" IS NOT NULL OR "deleted_at" IS NOT NULL);
