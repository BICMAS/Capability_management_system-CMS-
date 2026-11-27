-- CreateTable
CREATE TABLE "tenant_usage_hourly" (
    "organisation_id" UUID NOT NULL,
    "period_start" TIMESTAMPTZ(3) NOT NULL,
    "request_count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "tenant_usage_hourly_pkey" PRIMARY KEY ("organisation_id","period_start")
);

-- CreateIndex
CREATE INDEX "tenant_usage_hourly_period_start_idx" ON "tenant_usage_hourly"("period_start");

-- AddForeignKey
ALTER TABLE "tenant_usage_hourly" ADD CONSTRAINT "tenant_usage_hourly_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

