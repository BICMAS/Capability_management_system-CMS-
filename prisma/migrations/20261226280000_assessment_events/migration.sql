-- CreateTable
CREATE TABLE "candidate_assessment_events" (
    "id" UUID NOT NULL,
    "candidate_assessment_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "note" TEXT,
    "by_id" UUID,
    "by_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "candidate_assessment_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "candidate_assessment_events_candidate_assessment_id_created_at_idx" ON "candidate_assessment_events"("candidate_assessment_id", "created_at");

-- AddForeignKey
ALTER TABLE "candidate_assessment_events" ADD CONSTRAINT "candidate_assessment_events_candidate_assessment_id_fkey" FOREIGN KEY ("candidate_assessment_id") REFERENCES "candidate_assessments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
