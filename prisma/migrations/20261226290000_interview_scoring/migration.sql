-- AlterTable
ALTER TABLE "candidate_interviews" ADD COLUMN     "score" INTEGER,
ADD COLUMN     "scores" JSONB NOT NULL DEFAULT '{}';
