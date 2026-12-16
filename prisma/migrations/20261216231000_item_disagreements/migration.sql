-- AlterTable
ALTER TABLE "assessment_items" ADD COLUMN     "disagreement_at" TIMESTAMP(3),
ADD COLUMN     "disagreement_decided_at" TIMESTAMP(3),
ADD COLUMN     "disagreement_outcome" TEXT,
ADD COLUMN     "disagreement_reason" TEXT,
ADD COLUMN     "disagreement_reviewer_id" UUID;

-- CreateIndex
CREATE INDEX "assessment_items_disagreement_reviewer_id_idx" ON "assessment_items"("disagreement_reviewer_id");

