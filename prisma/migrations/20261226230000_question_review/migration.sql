-- AlterTable
ALTER TABLE "org_assessment_questions" ADD COLUMN     "review_comment" TEXT,
ADD COLUMN     "review_decision" TEXT,
ADD COLUMN     "reviewed_at" TIMESTAMP(3),
ADD COLUMN     "reviewed_by_id" UUID,
ADD COLUMN     "reviewed_by_name" TEXT;

