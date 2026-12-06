-- AlterEnum (own migration: Postgres cannot use a new enum value in the transaction that adds it)
ALTER TYPE "JobRoleStatus" ADD VALUE 'NOT_PROFILED' BEFORE 'DRAFT';
