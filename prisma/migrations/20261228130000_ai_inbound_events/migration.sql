-- CreateTable
CREATE TABLE "ai_inbound_events" (
    "id" UUID NOT NULL,
    "organisation_id" UUID NOT NULL,
    "event_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "subject" JSONB NOT NULL,
    "data" JSONB NOT NULL,
    "employee_id" UUID,
    "occurred_at" TIMESTAMP(3) NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_inbound_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_inbound_events_employee_id_type_occurred_at_idx" ON "ai_inbound_events"("employee_id", "type", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "ai_inbound_events_organisation_id_event_id_key" ON "ai_inbound_events"("organisation_id", "event_id");

-- AddForeignKey
ALTER TABLE "ai_inbound_events" ADD CONSTRAINT "ai_inbound_events_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_inbound_events" ADD CONSTRAINT "ai_inbound_events_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

