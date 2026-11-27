-- Directory columns: tenant reference ID, billing cycle / renewal date, shard count.

CREATE TYPE "BillingCycle" AS ENUM ('MONTHLY', 'ANNUAL');

ALTER TABLE "organisations"
  ADD COLUMN "reference" TEXT,
  ADD COLUMN "billing_cycle" "BillingCycle" NOT NULL DEFAULT 'MONTHLY',
  ADD COLUMN "renewal_date" DATE,
  ADD COLUMN "shard_count" INTEGER NOT NULL DEFAULT 1;

-- Backfill a reference for existing organisations, same format as src/lib/tenantReference.js:
-- <initials>-<4 digits>-<letter><1-2 digits>, e.g. "TechHub Solutions" -> THS-4412-A2.
UPDATE "organisations" o
SET "reference" = r.prefix
  || '-' || lpad(floor(random() * 10000)::int::text, 4, '0')
  || '-' || chr(65 + floor(random() * 26)::int) || floor(random() * 100)::int::text
FROM (
  SELECT id,
    CASE
      WHEN coalesce(array_length(w, 1), 0) = 0 THEN 'ORG'
      WHEN array_length(w, 1) = 1 THEN upper(left(w[1], 3))
      ELSE upper(left(w[1], 1) || left(w[2], 1) || coalesce(left(w[3], 1), ''))
    END AS prefix
  FROM (
    SELECT id,
      array_remove(
        regexp_split_to_array(
          regexp_replace(regexp_replace("name", '([a-z])([A-Z])', '\1 \2', 'g'), '[^A-Za-z0-9]+', ' ', 'g'),
          ' '
        ),
        ''
      ) AS w
    FROM "organisations"
  ) words
) r
WHERE o.id = r.id;

ALTER TABLE "organisations" ALTER COLUMN "reference" SET NOT NULL;

CREATE UNIQUE INDEX "organisations_reference_key" ON "organisations"("reference");
