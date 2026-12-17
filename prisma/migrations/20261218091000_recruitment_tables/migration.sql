-- CreateTable
CREATE TABLE "org_assessments" (
    "id" UUID NOT NULL,
    "organisation_id" UUID NOT NULL,
    "source_template_id" UUID,
    "name" TEXT NOT NULL,
    "purpose" TEXT NOT NULL DEFAULT '',
    "assessment_type" TEXT NOT NULL,
    "role_family" TEXT NOT NULL,
    "target_proficiency" TEXT NOT NULL,
    "duration_minutes" INTEGER NOT NULL DEFAULT 30,
    "competencies" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "pass_mark" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "return_note" TEXT,
    "submitted_at" TIMESTAMP(3),
    "submitted_by_id" UUID,
    "decided_at" TIMESTAMP(3),
    "decided_by_id" UUID,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "org_assessments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "org_assessment_questions" (
    "id" UUID NOT NULL,
    "assessment_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "response_type" TEXT NOT NULL,
    "competency" TEXT NOT NULL,
    "difficulty" TEXT NOT NULL,
    "rubric" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "org_assessment_questions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "org_assessment_options" (
    "id" UUID NOT NULL,
    "question_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "is_correct" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "org_assessment_options_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vacancies" (
    "id" UUID NOT NULL,
    "organisation_id" UUID NOT NULL,
    "job_role_id" UUID,
    "department_id" UUID,
    "assessment_id" UUID,
    "hiring_manager_user_id" UUID,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "location" TEXT NOT NULL DEFAULT '',
    "employment_type" TEXT NOT NULL DEFAULT 'full_time',
    "workplace" TEXT NOT NULL DEFAULT 'on_site',
    "salary_min" INTEGER,
    "salary_max" INTEGER,
    "currency" TEXT,
    "openings" INTEGER NOT NULL DEFAULT 1,
    "closing_date" DATE,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "return_note" TEXT,
    "submitted_at" TIMESTAMP(3),
    "submitted_by_id" UUID,
    "decided_at" TIMESTAMP(3),
    "decided_by_id" UUID,
    "published_at" TIMESTAMP(3),
    "closed_at" TIMESTAMP(3),
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vacancies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "applications" (
    "id" UUID NOT NULL,
    "organisation_id" UUID NOT NULL,
    "vacancy_id" UUID NOT NULL,
    "full_name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT,
    "cover_letter" TEXT NOT NULL DEFAULT '',
    "cv_file_name" TEXT,
    "cv_mime_type" TEXT,
    "cv" BYTEA,
    "consent_at" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'new',
    "assessment_score" INTEGER,
    "cv_bank_entry_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "applications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "application_notes" (
    "id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "author_id" UUID,
    "author_name" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'note',
    "text" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "application_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "candidate_assessments" (
    "id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "assessment_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "started_at" TIMESTAMP(3),
    "submitted_at" TIMESTAMP(3),
    "answers" JSONB NOT NULL DEFAULT '{}',
    "score" INTEGER,
    "correct" INTEGER,
    "total" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "candidate_assessments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "candidate_interviews" (
    "id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "questions" JSONB NOT NULL,
    "answers" JSONB NOT NULL DEFAULT '{}',
    "consent_at" TIMESTAMP(3),
    "submitted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "candidate_interviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cv_bank" (
    "id" UUID NOT NULL,
    "organisation_id" UUID NOT NULL,
    "full_name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT,
    "skills" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "notes" TEXT NOT NULL DEFAULT '',
    "cv_file_name" TEXT,
    "cv_mime_type" TEXT,
    "cv" BYTEA,
    "source" TEXT NOT NULL,
    "source_vacancy_id" UUID,
    "consent_at" TIMESTAMP(3) NOT NULL,
    "consent_until" TIMESTAMP(3) NOT NULL,
    "withdraw_token_hash" TEXT NOT NULL,
    "last_invited_at" TIMESTAMP(3),
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cv_bank_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "org_assessments_organisation_id_status_idx" ON "org_assessments"("organisation_id", "status");

-- CreateIndex
CREATE INDEX "org_assessment_questions_assessment_id_position_idx" ON "org_assessment_questions"("assessment_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "org_assessment_options_question_id_position_key" ON "org_assessment_options"("question_id", "position");

-- CreateIndex
CREATE INDEX "vacancies_organisation_id_status_idx" ON "vacancies"("organisation_id", "status");

-- CreateIndex
CREATE INDEX "applications_organisation_id_status_idx" ON "applications"("organisation_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "applications_vacancy_id_email_key" ON "applications"("vacancy_id", "email");

-- CreateIndex
CREATE INDEX "application_notes_application_id_created_at_idx" ON "application_notes"("application_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "candidate_assessments_token_hash_key" ON "candidate_assessments"("token_hash");

-- CreateIndex
CREATE INDEX "candidate_assessments_application_id_idx" ON "candidate_assessments"("application_id");

-- CreateIndex
CREATE UNIQUE INDEX "candidate_interviews_token_hash_key" ON "candidate_interviews"("token_hash");

-- CreateIndex
CREATE INDEX "candidate_interviews_application_id_idx" ON "candidate_interviews"("application_id");

-- CreateIndex
CREATE UNIQUE INDEX "cv_bank_withdraw_token_hash_key" ON "cv_bank"("withdraw_token_hash");

-- CreateIndex
CREATE INDEX "cv_bank_consent_until_idx" ON "cv_bank"("consent_until");

-- CreateIndex
CREATE UNIQUE INDEX "cv_bank_organisation_id_email_key" ON "cv_bank"("organisation_id", "email");

-- AddForeignKey
ALTER TABLE "org_assessments" ADD CONSTRAINT "org_assessments_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_assessment_questions" ADD CONSTRAINT "org_assessment_questions_assessment_id_fkey" FOREIGN KEY ("assessment_id") REFERENCES "org_assessments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_assessment_options" ADD CONSTRAINT "org_assessment_options_question_id_fkey" FOREIGN KEY ("question_id") REFERENCES "org_assessment_questions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vacancies" ADD CONSTRAINT "vacancies_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vacancies" ADD CONSTRAINT "vacancies_job_role_id_fkey" FOREIGN KEY ("job_role_id") REFERENCES "job_roles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vacancies" ADD CONSTRAINT "vacancies_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vacancies" ADD CONSTRAINT "vacancies_assessment_id_fkey" FOREIGN KEY ("assessment_id") REFERENCES "org_assessments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "applications" ADD CONSTRAINT "applications_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "applications" ADD CONSTRAINT "applications_vacancy_id_fkey" FOREIGN KEY ("vacancy_id") REFERENCES "vacancies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_notes" ADD CONSTRAINT "application_notes_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_assessments" ADD CONSTRAINT "candidate_assessments_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_assessments" ADD CONSTRAINT "candidate_assessments_assessment_id_fkey" FOREIGN KEY ("assessment_id") REFERENCES "org_assessments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_interviews" ADD CONSTRAINT "candidate_interviews_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cv_bank" ADD CONSTRAINT "cv_bank_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

