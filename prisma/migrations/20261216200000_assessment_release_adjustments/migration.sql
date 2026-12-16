-- AlterTable
ALTER TABLE "assessment_cycles" ADD COLUMN     "calibrated_at" TIMESTAMP(3),
ADD COLUMN     "calibrated_by_id" UUID,
ADD COLUMN     "calibration_note" TEXT;

-- AlterTable
ALTER TABLE "assessments" ADD COLUMN     "extension_at" TIMESTAMP(3),
ADD COLUMN     "extension_by_id" UUID,
ADD COLUMN     "extension_reason" TEXT,
ADD COLUMN     "extension_until" DATE;

-- CreateTable
CREATE TABLE "adjustment_requests" (
    "id" UUID NOT NULL,
    "assessment_id" UUID NOT NULL,
    "request" TEXT NOT NULL,
    "response_text" TEXT,
    "response_by_id" UUID,
    "response_by" TEXT,
    "responded_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "adjustment_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "adjustment_requests_assessment_id_created_at_idx" ON "adjustment_requests"("assessment_id", "created_at");

-- AddForeignKey
ALTER TABLE "adjustment_requests" ADD CONSTRAINT "adjustment_requests_assessment_id_fkey" FOREIGN KEY ("assessment_id") REFERENCES "assessments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

