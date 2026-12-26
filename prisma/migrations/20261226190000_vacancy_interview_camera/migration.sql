-- AlterTable
ALTER TABLE "vacancies" ADD COLUMN     "camera" TEXT NOT NULL DEFAULT 'off',
ADD COLUMN     "interview_enabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "interview_pass_mark" INTEGER,
ADD COLUMN     "interview_question_set_id" UUID;

-- AddForeignKey
ALTER TABLE "vacancies" ADD CONSTRAINT "vacancies_interview_question_set_id_fkey" FOREIGN KEY ("interview_question_set_id") REFERENCES "org_assessments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

