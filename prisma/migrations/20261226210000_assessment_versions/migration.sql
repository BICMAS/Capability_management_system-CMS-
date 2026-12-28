-- AlterTable
ALTER TABLE "org_assessments" ADD COLUMN     "approved_pass_mark" INTEGER,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "candidate_assessments" ADD COLUMN     "assessment_version" INTEGER;

-- AlterTable
ALTER TABLE "talent_assessments" ADD COLUMN     "org_assessment_version" INTEGER;

-- CreateTable
CREATE TABLE "org_assessment_versions" (
    "id" UUID NOT NULL,
    "assessment_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "approved_by_id" UUID,
    "approved_by_name" TEXT NOT NULL DEFAULT '',
    "approved_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "org_assessment_versions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "org_assessment_versions_assessment_id_version_key" ON "org_assessment_versions"("assessment_id", "version");

-- AddForeignKey
ALTER TABLE "org_assessment_versions" ADD CONSTRAINT "org_assessment_versions_assessment_id_fkey" FOREIGN KEY ("assessment_id") REFERENCES "org_assessments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

