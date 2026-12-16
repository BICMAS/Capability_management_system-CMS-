-- CreateEnum
CREATE TYPE "AssessmentCycleStatus" AS ENUM ('SCHEDULED', 'ACTIVE', 'COMPLETED');

-- CreateEnum
CREATE TYPE "VerificationDecision" AS ENUM ('VERIFIED', 'MORE_EVIDENCE', 'NOT_VERIFIED');

-- CreateEnum
CREATE TYPE "EvidenceKind" AS ENUM ('WORK', 'CERTIFICATE', 'EXPLANATION');

-- CreateTable
CREATE TABLE "assessment_cycles" (
    "id" UUID NOT NULL,
    "organisation_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "department_id" UUID,
    "scope_key" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "cycles_per_year" INTEGER NOT NULL,
    "number" INTEGER NOT NULL,
    "period" TEXT NOT NULL,
    "verification_deadline" DATE NOT NULL,
    "status" "AssessmentCycleStatus" NOT NULL DEFAULT 'SCHEDULED',
    "starts_on" DATE,
    "ends_on" DATE,
    "verify_by" DATE,
    "interview_minutes" INTEGER NOT NULL DEFAULT 15,
    "evidence_required_from" INTEGER,
    "excluded" JSONB NOT NULL DEFAULT '[]',
    "activated_at" TIMESTAMP(3),
    "closed_at" TIMESTAMP(3),
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "assessment_cycles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assessments" (
    "id" UUID NOT NULL,
    "organisation_id" UUID NOT NULL,
    "cycle_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "job_role_id" UUID NOT NULL,
    "employee_name" TEXT NOT NULL,
    "department_name" TEXT,
    "job_role_title" TEXT NOT NULL,
    "profile_version" TIMESTAMP(3),
    "reviewer_user_id" UUID,
    "submitted_at" TIMESTAMP(3),
    "released_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "assessments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assessment_items" (
    "id" UUID NOT NULL,
    "assessment_id" UUID NOT NULL,
    "skill_key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT,
    "required_level" INTEGER NOT NULL,
    "essential" BOOLEAN NOT NULL DEFAULT false,
    "self_level" INTEGER,
    "self_rated_at" TIMESTAMP(3),
    "written" TEXT,
    "recommendation" JSONB,
    "current_verification_id" UUID,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "assessment_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "verifications" (
    "id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "decision" "VerificationDecision" NOT NULL,
    "level" INTEGER,
    "feedback" TEXT NOT NULL,
    "late" BOOLEAN NOT NULL DEFAULT false,
    "by_user_id" UUID,
    "recommendation_level" INTEGER,
    "adjustment_reason" TEXT,
    "next_action" TEXT,
    "second_review" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "verifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evidence" (
    "id" UUID NOT NULL,
    "assessment_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "kind" "EvidenceKind" NOT NULL,
    "notes" TEXT,
    "work_date" DATE,
    "added_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "evidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evidence_skills" (
    "evidence_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,

    CONSTRAINT "evidence_skills_pkey" PRIMARY KEY ("evidence_id","item_id")
);

-- CreateTable
CREATE TABLE "evidence_files" (
    "id" UUID NOT NULL,
    "evidence_id" UUID NOT NULL,
    "file_name" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "data" BYTEA NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "evidence_files_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assessment_events" (
    "id" UUID NOT NULL,
    "assessment_id" UUID NOT NULL,
    "actor_user_id" UUID,
    "actor_name" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "detail" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assessment_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "assessment_cycles_organisation_id_status_idx" ON "assessment_cycles"("organisation_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "assessment_cycles_organisation_id_scope_key_year_cycles_per_key" ON "assessment_cycles"("organisation_id", "scope_key", "year", "cycles_per_year", "number");

-- CreateIndex
CREATE INDEX "assessments_reviewer_user_id_idx" ON "assessments"("reviewer_user_id");

-- CreateIndex
CREATE INDEX "assessments_employee_id_idx" ON "assessments"("employee_id");

-- CreateIndex
CREATE UNIQUE INDEX "assessments_cycle_id_employee_id_key" ON "assessments"("cycle_id", "employee_id");

-- CreateIndex
CREATE UNIQUE INDEX "assessment_items_current_verification_id_key" ON "assessment_items"("current_verification_id");

-- CreateIndex
CREATE UNIQUE INDEX "assessment_items_assessment_id_skill_key_key" ON "assessment_items"("assessment_id", "skill_key");

-- CreateIndex
CREATE INDEX "verifications_item_id_idx" ON "verifications"("item_id");

-- CreateIndex
CREATE INDEX "evidence_assessment_id_idx" ON "evidence"("assessment_id");

-- CreateIndex
CREATE INDEX "evidence_files_evidence_id_idx" ON "evidence_files"("evidence_id");

-- CreateIndex
CREATE INDEX "assessment_events_assessment_id_created_at_idx" ON "assessment_events"("assessment_id", "created_at");

-- AddForeignKey
ALTER TABLE "assessment_cycles" ADD CONSTRAINT "assessment_cycles_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_cycle_id_fkey" FOREIGN KEY ("cycle_id") REFERENCES "assessment_cycles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_job_role_id_fkey" FOREIGN KEY ("job_role_id") REFERENCES "job_roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_reviewer_user_id_fkey" FOREIGN KEY ("reviewer_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessment_items" ADD CONSTRAINT "assessment_items_assessment_id_fkey" FOREIGN KEY ("assessment_id") REFERENCES "assessments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessment_items" ADD CONSTRAINT "assessment_items_current_verification_id_fkey" FOREIGN KEY ("current_verification_id") REFERENCES "verifications"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "verifications" ADD CONSTRAINT "verifications_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "assessment_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "verifications" ADD CONSTRAINT "verifications_by_user_id_fkey" FOREIGN KEY ("by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_assessment_id_fkey" FOREIGN KEY ("assessment_id") REFERENCES "assessments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence_skills" ADD CONSTRAINT "evidence_skills_evidence_id_fkey" FOREIGN KEY ("evidence_id") REFERENCES "evidence"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence_skills" ADD CONSTRAINT "evidence_skills_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "assessment_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence_files" ADD CONSTRAINT "evidence_files_evidence_id_fkey" FOREIGN KEY ("evidence_id") REFERENCES "evidence"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assessment_events" ADD CONSTRAINT "assessment_events_assessment_id_fkey" FOREIGN KEY ("assessment_id") REFERENCES "assessments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

