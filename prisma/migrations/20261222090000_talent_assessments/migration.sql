-- CreateTable
CREATE TABLE "talent_assessments" (
    "id" UUID NOT NULL,
    "organisation_id" UUID NOT NULL,
    "org_assessment_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "job_role_id" UUID NOT NULL,
    "role_profile_version" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'development',
    "title" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'assigned',
    "due_at" TIMESTAMP(3),
    "rubric" JSONB NOT NULL,
    "responses" JSONB NOT NULL DEFAULT '{}',
    "assigned_by_id" UUID,
    "started_at" TIMESTAMP(3),
    "submitted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "talent_assessments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "talent_assessment_reports" (
    "id" UUID NOT NULL,
    "talent_assessment_id" UUID NOT NULL,
    "report" JSONB NOT NULL,
    "source" JSONB NOT NULL DEFAULT '{}',
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "talent_assessment_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "talent_assessments_organisation_id_status_idx" ON "talent_assessments"("organisation_id", "status");

-- CreateIndex
CREATE INDEX "talent_assessments_employee_id_idx" ON "talent_assessments"("employee_id");

-- CreateIndex
CREATE INDEX "talent_assessment_reports_talent_assessment_id_idx" ON "talent_assessment_reports"("talent_assessment_id");

-- AddForeignKey
ALTER TABLE "talent_assessments" ADD CONSTRAINT "talent_assessments_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "talent_assessments" ADD CONSTRAINT "talent_assessments_org_assessment_id_fkey" FOREIGN KEY ("org_assessment_id") REFERENCES "org_assessments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "talent_assessments" ADD CONSTRAINT "talent_assessments_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "talent_assessment_reports" ADD CONSTRAINT "talent_assessment_reports_talent_assessment_id_fkey" FOREIGN KEY ("talent_assessment_id") REFERENCES "talent_assessments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
