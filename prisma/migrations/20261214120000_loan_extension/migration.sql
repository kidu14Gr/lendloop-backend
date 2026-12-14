-- AlterTable
ALTER TABLE "loan_events" ADD COLUMN     "extended_to" TIMESTAMPTZ(3),
ADD COLUMN     "kind" VARCHAR(32);

-- AlterTable
ALTER TABLE "loans" ADD COLUMN     "extension_ends_at" TIMESTAMPTZ(3),
ADD COLUMN     "extension_note" VARCHAR(500);
