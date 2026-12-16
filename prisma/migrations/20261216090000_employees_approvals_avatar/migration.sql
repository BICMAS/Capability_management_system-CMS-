-- CreateEnum
CREATE TYPE "WorkforceChangeKind" AS ENUM ('NEW_EMPLOYEE', 'IMPORT', 'MAPPING', 'REMOVAL');

-- CreateEnum
CREATE TYPE "WorkforceChangeStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

-- AlterTable
ALTER TABLE "employees" ADD COLUMN     "last_working_day" DATE,
ADD COLUMN     "removal_reason" TEXT;

-- AlterTable
ALTER TABLE "job_roles" ADD COLUMN     "review_note" TEXT,
ADD COLUMN     "reviewed_at" TIMESTAMP(3),
ADD COLUMN     "reviewed_by_id" UUID,
ADD COLUMN     "submitted_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "organisations" ADD COLUMN     "employee_approvals" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "workforce_changes" (
    "id" UUID NOT NULL,
    "organisation_id" UUID NOT NULL,
    "kind" "WorkforceChangeKind" NOT NULL,
    "status" "WorkforceChangeStatus" NOT NULL DEFAULT 'PENDING',
    "employee_id" UUID,
    "payload" JSONB NOT NULL,
    "summary" TEXT NOT NULL,
    "submitted_by_id" UUID,
    "decided_by_id" UUID,
    "decided_at" TIMESTAMP(3),
    "decision_note" TEXT,
    "result" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "workforce_changes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "avatar_sessions" (
    "id" UUID NOT NULL,
    "organisation_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "purpose" TEXT NOT NULL,
    "assessment_id" UUID,
    "provider" TEXT NOT NULL DEFAULT 'heygen',
    "provider_session_id" TEXT,
    "max_minutes" INTEGER NOT NULL,
    "sandbox" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "avatar_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "workforce_changes_organisation_id_status_idx" ON "workforce_changes"("organisation_id", "status");

-- CreateIndex
CREATE INDEX "workforce_changes_employee_id_status_idx" ON "workforce_changes"("employee_id", "status");

-- CreateIndex
CREATE INDEX "avatar_sessions_organisation_id_user_id_created_at_idx" ON "avatar_sessions"("organisation_id", "user_id", "created_at");

-- AddForeignKey
ALTER TABLE "workforce_changes" ADD CONSTRAINT "workforce_changes_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workforce_changes" ADD CONSTRAINT "workforce_changes_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workforce_changes" ADD CONSTRAINT "workforce_changes_submitted_by_id_fkey" FOREIGN KEY ("submitted_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workforce_changes" ADD CONSTRAINT "workforce_changes_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "avatar_sessions" ADD CONSTRAINT "avatar_sessions_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "avatar_sessions" ADD CONSTRAINT "avatar_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

