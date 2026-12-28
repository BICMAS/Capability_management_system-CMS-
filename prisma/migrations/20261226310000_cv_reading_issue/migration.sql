-- AlterTable
ALTER TABLE "applications" ADD COLUMN     "cv_issue_at" TIMESTAMP(3),
ADD COLUMN     "cv_issue_by_id" UUID,
ADD COLUMN     "cv_issue_by_name" TEXT,
ADD COLUMN     "cv_issue_note" TEXT;
