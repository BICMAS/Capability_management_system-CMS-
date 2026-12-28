-- AlterTable
ALTER TABLE "candidate_assessments" ADD COLUMN     "extra_time" JSONB NOT NULL DEFAULT '[]';
