-- Replaces the fixed UserRole enum with per-organisation custom roles, adds platform-level
-- super admins (no organisation), and adds single-use password setup tokens for email invites.
-- Existing users keep equivalent access: each enum value in use becomes a role in their organisation.

-- CreateTable
CREATE TABLE "roles" (
    "id" UUID NOT NULL,
    "organisation_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "permissions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "roles_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "roles_organisation_id_name_key" ON "roles"("organisation_id", "name");

-- AddForeignKey
ALTER TABLE "roles" ADD CONSTRAINT "roles_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Every existing organisation gets the built-in admin role (new ones get it from the API).
INSERT INTO "roles" ("id", "organisation_id", "name", "description", "permissions", "is_system", "updated_at")
SELECT gen_random_uuid(), o."id", 'Organisation Admin', 'Full access to this organisation.', ARRAY[]::TEXT[], true, CURRENT_TIMESTAMP
FROM "organisations" o;

-- Recreate the old non-admin roles, but only in organisations that have users with them.
INSERT INTO "roles" ("id", "organisation_id", "name", "permissions", "updated_at")
SELECT gen_random_uuid(), u."organisation_id", m."name", m."permissions", CURRENT_TIMESTAMP
FROM (SELECT DISTINCT "organisation_id", "role" FROM "users" WHERE "role" <> 'ADMIN') u
JOIN (
    VALUES
        ('EMPLOYEE'::"UserRole", 'Employee', ARRAY[]::TEXT[]),
        ('LINE_MANAGER'::"UserRole", 'Line Manager', ARRAY['users.view']),
        ('HR_LD'::"UserRole", 'HR & L&D', ARRAY['users.view', 'users.manage', 'roles.view', 'roles.manage'])
) AS m("role", "name", "permissions") ON m."role" = u."role";

-- AlterTable
ALTER TABLE "users" ADD COLUMN "is_super_admin" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "role_id" UUID;

-- Point each user at the role that replaces their enum value.
UPDATE "users" u
SET "role_id" = r."id"
FROM "roles" r
WHERE r."organisation_id" = u."organisation_id"
  AND r."name" = CASE u."role"
      WHEN 'ADMIN' THEN 'Organisation Admin'
      WHEN 'EMPLOYEE' THEN 'Employee'
      WHEN 'LINE_MANAGER' THEN 'Line Manager'
      WHEN 'HR_LD' THEN 'HR & L&D'
  END;

ALTER TABLE "users" DROP COLUMN "role",
ALTER COLUMN "organisation_id" DROP NOT NULL;

-- DropEnum
DROP TYPE "UserRole";

-- Super admins belong to no organisation and have no role; everyone else belongs to exactly one.
ALTER TABLE "users" ADD CONSTRAINT "users_super_admin_scope_check" CHECK (
    ("is_super_admin" AND "organisation_id" IS NULL AND "role_id" IS NULL)
    OR (NOT "is_super_admin" AND "organisation_id" IS NOT NULL)
);

-- CreateIndex
CREATE INDEX "users_role_id_idx" ON "users"("role_id");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CreateTable
CREATE TABLE "password_setup_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "password_setup_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "password_setup_tokens_token_hash_key" ON "password_setup_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "password_setup_tokens_user_id_idx" ON "password_setup_tokens"("user_id");

-- AddForeignKey
ALTER TABLE "password_setup_tokens" ADD CONSTRAINT "password_setup_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
