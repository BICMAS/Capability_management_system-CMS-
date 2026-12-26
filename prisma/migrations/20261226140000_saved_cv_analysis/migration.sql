-- AlterTable
ALTER TABLE "applications" ADD COLUMN     "cv_analysis" JSONB;

-- CreateTable
CREATE TABLE "cv_bank_fit_checks" (
    "id" UUID NOT NULL,
    "cv_bank_entry_id" UUID NOT NULL,
    "vacancy_id" UUID NOT NULL,
    "result" JSONB NOT NULL,
    "role_title" TEXT NOT NULL,
    "analysed_by_id" UUID,
    "analysed_by_name" TEXT NOT NULL,
    "analysed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cv_bank_fit_checks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cv_bank_fit_checks_cv_bank_entry_id_vacancy_id_key" ON "cv_bank_fit_checks"("cv_bank_entry_id", "vacancy_id");

-- AddForeignKey
ALTER TABLE "cv_bank_fit_checks" ADD CONSTRAINT "cv_bank_fit_checks_cv_bank_entry_id_fkey" FOREIGN KEY ("cv_bank_entry_id") REFERENCES "cv_bank"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cv_bank_fit_checks" ADD CONSTRAINT "cv_bank_fit_checks_vacancy_id_fkey" FOREIGN KEY ("vacancy_id") REFERENCES "vacancies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

