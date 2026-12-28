-- CreateTable
CREATE TABLE "candidate_interview_events" (
    "id" UUID NOT NULL,
    "candidate_interview_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "note" TEXT,
    "by_id" UUID,
    "by_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "candidate_interview_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "candidate_interview_events_candidate_interview_id_created_a_idx" ON "candidate_interview_events"("candidate_interview_id", "created_at");

-- AddForeignKey
ALTER TABLE "candidate_interview_events" ADD CONSTRAINT "candidate_interview_events_candidate_interview_id_fkey" FOREIGN KEY ("candidate_interview_id") REFERENCES "candidate_interviews"("id") ON DELETE CASCADE ON UPDATE CASCADE;

