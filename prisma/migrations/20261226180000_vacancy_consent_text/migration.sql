-- AlterTable
ALTER TABLE "vacancies" ADD COLUMN     "consent_text" TEXT;

-- AlterTable
ALTER TABLE "applications" ADD COLUMN     "consent_text" TEXT NOT NULL DEFAULT '';

