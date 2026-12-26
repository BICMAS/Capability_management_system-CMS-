-- AlterTable
ALTER TABLE "applications" ADD COLUMN     "referral_reason" TEXT,
ADD COLUMN     "referred_at" TIMESTAMP(3),
ADD COLUMN     "referred_by_id" UUID,
ADD COLUMN     "referred_by_name" TEXT;

