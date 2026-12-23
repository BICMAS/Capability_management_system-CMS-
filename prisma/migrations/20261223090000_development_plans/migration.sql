-- AlterTable
ALTER TABLE "goals" ADD COLUMN     "expected_outcomes" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "from_level" INTEGER,
ADD COLUMN     "milestones" JSONB,
ADD COLUMN     "plan_id" UUID,
ADD COLUMN     "priority" TEXT,
ADD COLUMN     "sort_order" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "success_indicator_ids" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "development_plans" (
    "id" UUID NOT NULL,
    "organisation_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "owner_employee_id" UUID,
    "job_role_id" UUID,
    "profile_version" TEXT,
    "start_date" DATE,
    "end_date" DATE,
    "objectives" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'active',
    "source" JSONB,
    "history" JSONB NOT NULL DEFAULT '[]',
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "development_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "development_plan_actions" (
    "id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "goal_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "resource_id" UUID,
    "scenario_id" TEXT,
    "success_indicator_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "due_date" DATE,
    "status" TEXT NOT NULL DEFAULT 'not_started',
    "training_item_id" UUID,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "development_plan_actions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "development_plans_organisation_id_employee_id_status_idx" ON "development_plans"("organisation_id", "employee_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "development_plan_actions_training_item_id_key" ON "development_plan_actions"("training_item_id");

-- CreateIndex
CREATE INDEX "development_plan_actions_plan_id_idx" ON "development_plan_actions"("plan_id");

-- CreateIndex
CREATE INDEX "development_plan_actions_goal_id_idx" ON "development_plan_actions"("goal_id");

-- CreateIndex
CREATE INDEX "goals_plan_id_idx" ON "goals"("plan_id");

-- AddForeignKey
ALTER TABLE "goals" ADD CONSTRAINT "goals_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "development_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "development_plans" ADD CONSTRAINT "development_plans_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "development_plans" ADD CONSTRAINT "development_plans_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "development_plan_actions" ADD CONSTRAINT "development_plan_actions_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "development_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "development_plan_actions" ADD CONSTRAINT "development_plan_actions_goal_id_fkey" FOREIGN KEY ("goal_id") REFERENCES "goals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "development_plan_actions" ADD CONSTRAINT "development_plan_actions_resource_id_fkey" FOREIGN KEY ("resource_id") REFERENCES "learning_resources"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "development_plan_actions" ADD CONSTRAINT "development_plan_actions_training_item_id_fkey" FOREIGN KEY ("training_item_id") REFERENCES "training_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;

