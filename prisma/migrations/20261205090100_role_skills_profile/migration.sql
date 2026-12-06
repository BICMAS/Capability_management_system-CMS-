-- AlterTable
ALTER TABLE "job_roles" ADD COLUMN     "job_description" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "profile_generated_at" TIMESTAMP(3),
ADD COLUMN     "use_industry_standards" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "use_internal_framework" BOOLEAN NOT NULL DEFAULT true,
ALTER COLUMN "status" SET DEFAULT 'NOT_PROFILED';

-- CreateTable
CREATE TABLE "job_role_skills" (
    "id" UUID NOT NULL,
    "job_role_id" UUID NOT NULL,
    "skill_ref" TEXT,
    "name" TEXT NOT NULL,
    "category" TEXT,
    "description" TEXT,
    "required_level" INTEGER,
    "weight" DOUBLE PRECISION,
    "source" TEXT,
    "is_approved" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "job_role_skills_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "job_role_skills_job_role_id_idx" ON "job_role_skills"("job_role_id");

-- AddForeignKey
ALTER TABLE "job_role_skills" ADD CONSTRAINT "job_role_skills_job_role_id_fkey" FOREIGN KEY ("job_role_id") REFERENCES "job_roles"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Roles created before this change have no skills profile yet.
UPDATE "job_roles" SET "status" = 'NOT_PROFILED' WHERE "status" = 'DRAFT';
