-- AlterTable
ALTER TABLE "org_assessment_questions" ADD COLUMN     "scenario_id" TEXT;

-- AlterTable
ALTER TABLE "candidate_assessments" ADD COLUMN     "roleplays" JSONB NOT NULL DEFAULT '{}';

-- AlterTable
ALTER TABLE "talent_assessments" ADD COLUMN     "roleplays" JSONB NOT NULL DEFAULT '{}';
