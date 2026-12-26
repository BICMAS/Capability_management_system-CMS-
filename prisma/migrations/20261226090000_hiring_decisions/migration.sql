-- CreateTable
CREATE TABLE "hiring_decisions" (
    "id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "decision" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "from_outcome" TEXT,
    "to_outcome" TEXT,
    "by_user_id" UUID,
    "by_name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hiring_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "hiring_decisions_application_id_created_at_idx" ON "hiring_decisions"("application_id", "created_at");

-- AddForeignKey
ALTER TABLE "hiring_decisions" ADD CONSTRAINT "hiring_decisions_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;

