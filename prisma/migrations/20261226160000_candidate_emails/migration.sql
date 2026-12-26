-- CreateTable
CREATE TABLE "candidate_emails" (
    "id" UUID NOT NULL,
    "organisation_id" UUID NOT NULL,
    "application_id" UUID,
    "vacancy_id" UUID,
    "cv_bank_entry_id" UUID,
    "to" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "sent_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "candidate_emails_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "candidate_emails_application_id_sent_at_idx" ON "candidate_emails"("application_id", "sent_at");

-- CreateIndex
CREATE INDEX "candidate_emails_vacancy_id_sent_at_idx" ON "candidate_emails"("vacancy_id", "sent_at");

-- CreateIndex
CREATE INDEX "candidate_emails_cv_bank_entry_id_sent_at_idx" ON "candidate_emails"("cv_bank_entry_id", "sent_at");

-- AddForeignKey
ALTER TABLE "candidate_emails" ADD CONSTRAINT "candidate_emails_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_emails" ADD CONSTRAINT "candidate_emails_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_emails" ADD CONSTRAINT "candidate_emails_vacancy_id_fkey" FOREIGN KEY ("vacancy_id") REFERENCES "vacancies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_emails" ADD CONSTRAINT "candidate_emails_cv_bank_entry_id_fkey" FOREIGN KEY ("cv_bank_entry_id") REFERENCES "cv_bank"("id") ON DELETE CASCADE ON UPDATE CASCADE;

