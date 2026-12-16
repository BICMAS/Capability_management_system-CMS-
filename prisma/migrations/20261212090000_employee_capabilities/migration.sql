-- CreateTable
CREATE TABLE "employee_capabilities" (
    "id" UUID NOT NULL,
    "organisation_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "skill_key" TEXT NOT NULL,
    "skill_name" TEXT NOT NULL,
    "self_assessed_level" INTEGER,
    "self_assessed_at" TIMESTAMP(3),
    "verified_level" INTEGER,
    "verified_at" TIMESTAMP(3),
    "verified_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "employee_capabilities_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "employee_capabilities_organisation_id_idx" ON "employee_capabilities"("organisation_id");

-- CreateIndex
CREATE UNIQUE INDEX "employee_capabilities_employee_id_skill_key_key" ON "employee_capabilities"("employee_id", "skill_key");

-- AddForeignKey
ALTER TABLE "employee_capabilities" ADD CONSTRAINT "employee_capabilities_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_capabilities" ADD CONSTRAINT "employee_capabilities_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_capabilities" ADD CONSTRAINT "employee_capabilities_verified_by_id_fkey" FOREIGN KEY ("verified_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

