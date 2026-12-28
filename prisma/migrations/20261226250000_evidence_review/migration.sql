-- AlterTable
ALTER TABLE "personal_evidence" ADD COLUMN     "review_note" TEXT,
ADD COLUMN     "review_status" TEXT,
ADD COLUMN     "reviewed_at" TIMESTAMP(3),
ADD COLUMN     "reviewed_by_id" UUID,
ADD COLUMN     "reviewed_by_name" TEXT;

