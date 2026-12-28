-- CreateTable
CREATE TABLE "org_assessment_roles" (
    "assessment_id" UUID NOT NULL,
    "job_role_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "org_assessment_roles_pkey" PRIMARY KEY ("assessment_id","job_role_id")
);

-- CreateIndex
CREATE INDEX "org_assessment_roles_job_role_id_idx" ON "org_assessment_roles"("job_role_id");

-- AddForeignKey
ALTER TABLE "org_assessment_roles" ADD CONSTRAINT "org_assessment_roles_assessment_id_fkey" FOREIGN KEY ("assessment_id") REFERENCES "org_assessments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_assessment_roles" ADD CONSTRAINT "org_assessment_roles_job_role_id_fkey" FOREIGN KEY ("job_role_id") REFERENCES "job_roles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

