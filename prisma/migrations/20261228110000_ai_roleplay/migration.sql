-- AlterTable
ALTER TABLE "org_assessment_questions" ADD COLUMN     "scenario_id" TEXT;

-- AlterTable
ALTER TABLE "candidate_assessments" ADD COLUMN     "roleplays" JSONB NOT NULL DEFAULT '{}';

-- AlterTable
ALTER TABLE "talent_assessments" ADD COLUMN     "roleplays" JSONB NOT NULL DEFAULT '{}';
┌─────────────────────────────────────────────────────────┐
│  Update available 7.10.1 -> 8.0.1                       │
│                                                         │
│  This is a major update - please follow the guide at    │
│  https://pris.ly/d/major-version-upgrade                │
│                                                         │
│  Run the following to update                            │
│    npm i --save-dev prisma@latest                       │
│    npm i @prisma/client@latest                          │
└─────────────────────────────────────────────────────────┘

