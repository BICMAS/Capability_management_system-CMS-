# BICMAS API

Backend for the **BICMAS Capability Management System (BCMS)**: Node.js + Express 5, PostgreSQL with pgvector, and Prisma 7.

## Requirements

- Node.js 22+
- A Railway PostgreSQL database

## Getting started

```bash
cp .env.example .env     # then set DATABASE_URL and JWT_SECRET
npm install              # also runs `prisma generate`
npm run db:deploy        # apply migrations to the Railway database
npm run user:create-super-admin -- --email you@company.com --first Ada --last Admin
npm run dev              # API on http://localhost:4000 (auto-restarts on change)
```

`user:create-super-admin` creates the platform super admin. It prompts for the password (minimum 12 characters), or reads it from `ADMIN_PASSWORD`. Run it again to reset that password. Everyone else is invited by email (see [Roles and access](#roles-and-access)).

Check it is running:

- `GET /api/v1/health`: liveness (the process is up)
- `GET /api/v1/health/ready`: readiness (database reachable, pgvector version)

## Trying the API

[docs/curl.md](docs/curl.md) has a ready-to-paste curl command for every endpoint, plus a typical end-to-end run.

## Public tenant lookup

`GET /api/v1/tenants/:slug` needs no login. A tenant's login page at `<slug>.bicmas.com` uses it to check the tenant exists before showing the sign-in form.

- `200 { "tenant": { "slug", "name", "status": "active" | "suspended" } }`
- `404 TENANT_NOT_FOUND` for unknown slugs and for drafts (drafts are not tenants yet)
- Limited to 60 lookups per minute per IP, to make guessing tenant names harder

For checking whether a slug is free while setting up an organisation, super admins use `GET /organisations/slug-availability` instead.

## Authentication

Login returns a JWT access token. Send it on later requests as `Authorization: Bearer <token>`.

### `POST /api/v1/auth/login`

```json
// request
{ "email": "ada@acme.com", "password": "..." }

// 200 response
{
  "accessToken": "eyJhbGciOi...",
  "tokenType": "Bearer",
  "expiresIn": 3600,
  "user": {
    "id": "…", "email": "ada@acme.com", "firstName": "Ada", "lastName": "Admin",
    "isSuperAdmin": false, "lastLoginAt": "2026-11-25T10:00:00.000Z",
    "organisation": { "id": "…", "name": "Acme", "slug": "acme" },        // null for super admins
    "role": { "id": "…", "name": "Field Supervisor", "isSystem": false }, // null for super admins
    "permissions": ["users.view", "roles.view"]
  }
}
```

| Status | `error.code`          | When                                                                                               |
| ------ | --------------------- | -------------------------------------------------------------------------------------------------- |
| 400    | `BAD_REQUEST`         | Missing or invalid email/password (see `error.details`)                                            |
| 401    | `INVALID_CREDENTIALS` | Wrong email or password (same message for both), or an invited user who has not set a password yet |
| 403    | `ACCOUNT_DISABLED`    | User or their organisation is deactivated                                                          |
| 429    | `TOO_MANY_REQUESTS`   | More than 10 login attempts from one IP within 15 minutes                                          |

### `GET /api/v1/auth/me`

Requires the bearer token. Returns `{ "user": { ... } }` in the same shape as above. Responds `401` if the token is missing, invalid or expired, or if the account has since been disabled.

### `POST /api/v1/auth/set-password`

Used by the web app's `/set-password?token=...` page (the link in invite emails). No auth header.

```json
// request
{ "token": "<token from the link>", "password": "at least 12 characters" }

// 200 response
{ "message": "Password set. You can now sign in.", "email": "ada@acme.com" }
```

A link works once and expires after `INVITE_TTL_HOURS` (default 72). Otherwise the response is `400 INVALID_TOKEN`; ask an admin to resend the invite.

### Protecting routes

```js
import { authenticate, requirePermission, requireSuperAdmin } from '../../middleware/auth.js';

router.get('/roles', authenticate, requirePermission('roles.view'), controller.list); // org users with a permission
router.post('/organisations', authenticate, requireSuperAdmin, controller.create); // platform super admins
```

`authenticate` loads the user's current role on every request, so role changes and deactivations apply immediately. It sets `req.auth = { userId, organisationId, isSuperAdmin, isOrgAdmin, permissions }`. Scope every organisation query with `req.auth.organisationId`.

## Roles and access

There are two levels:

- **Super admin** (platform). Belongs to no organisation. Creates and manages organisations. Created with `npm run user:create-super-admin`.
- **Organisation users.** Each belongs to one organisation and has one role. Creating an organisation automatically creates its built-in **Organisation Admin** role (every permission, cannot be edited or deleted) and invites its first admin by email. The org admin then creates custom roles from the permission checklist and invites people into them.

Permissions live in [`src/lib/permissions.js`](src/lib/permissions.js): `users.view`, `users.manage`, `roles.view`, `roles.manage`. Add new ones there as modules are built; Organisation Admins get them automatically.

Guard rails:

- Nobody can create, edit or assign a role that grants more than they hold, and only Organisation Admins can make someone an Organisation Admin.
- Users cannot change their own role or deactivate themselves.
- An organisation always keeps at least one active Organisation Admin (`409 LAST_ADMIN`).
- A role still assigned to users cannot be deleted (`409 ROLE_IN_USE`).

Invited users get an email with a single-use set-password link. Without `SMTP_URL` (local dev) the email, including the link, is written to the server log instead. If an email fails to send, the response has `"inviteSent": false` and the invite can be resent.

### Super admin: `/api/v1/organisations`

These endpoints back the tenant setup form (General Configuration + Initial Admin Account).

| Form field         | API field                                                                         |
| ------------------ | --------------------------------------------------------------------------------- |
| Legal entity name  | `name`                                                                            |
| Tenant URL slug    | `slug` (`acme` -> acme.bicmas.com; generated from the name if omitted)            |
| Subscription tier  | `subscriptionTier`: `ENTERPRISE_PLUS`, `STANDARD` or `PILOT_TRIAL`                |
| Features checklist | `features`: array of feature keys (omit to use the tier's defaults)               |
| Admin name         | `admin.name` (full name; split into first and last name)                          |
| Admin email        | `admin.email`                                                                     |
| Billing cycle      | `billingCycle`: `MONTHLY` (default) or `ANNUAL`                                   |
| Renewal date       | `renewalDate`: `"2027-01-12"`, `ANNUAL` only (default: a year after provisioning) |
| Shards             | `shardCount`: 1–64 (default 1)                                                    |

| Button                               | Call                                                       |
| ------------------------------------ | ---------------------------------------------------------- |
| Provision Resources (new form)       | `POST /organisations` — every field required               |
| Save Draft (new form)                | `POST /organisations/drafts` — only `name` required        |
| Save Draft (existing draft)          | `PATCH /organisations/:id` — `null` or `""` clears a field |
| Provision Resources (existing draft) | `POST /organisations/:id/provision`                        |

Provisioning creates the organisation's "Organisation Admin" role and its admin, and emails the admin a set-password link. It completes immediately; the response shows `status: "mfa_pending"` until the admin sets their password. Drafts create no users and send no email.

| Method and path                                                   | Body                                                                                                                          | Result                                                                             |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `GET /organisations/features`                                     |                                                                                                                               | `{ features: [{ key, label, description }] }` for the checklist                    |
| `GET /organisations/subscription-tiers`                           |                                                                                                                               | `{ tiers: [{ value, label, defaultFeatures }] }` for the dropdown                  |
| `GET /organisations/slug-availability?slug=acme`                  |                                                                                                                               | `{ slug, available, reason?: taken/reserved/invalid, message? }`                   |
| `POST /organisations`                                             | `{ name, slug?, subscriptionTier, features?, admin: { name, email } }`                                                        | `201 { organisation, admin, inviteSent }`                                          |
| `POST /organisations/drafts`                                      | `{ name, slug?, subscriptionTier?, features?, admin?: { name?, email? } }`                                                    | `201 { organisation }` with `status: "draft"`, `draftAdmin`                        |
| `POST /organisations/:id/provision`                               |                                                                                                                               | `{ organisation, admin, inviteSent }`; `400 DRAFT_INCOMPLETE` lists missing fields |
| `GET /organisations?search=&status=&sort=&order=&page=&pageSize=` |                                                                                                                               | `{ organisations, pagination }` (the tenant directory, see below)                  |
| `GET /organisations/:id`                                          |                                                                                                                               | `{ organisation }`: the directory fields plus its `admins`                         |
| `PATCH /organisations/:id`                                        | draft: any form field; active: `{ name?, subscriptionTier?, features?, billingCycle?, renewalDate?, shardCount?, isActive? }` | `{ organisation }`; `isActive: false` suspends every sign-in                       |
| `DELETE /organisations/:id`                                       |                                                                                                                               | `204`; drafts only (`409 NOT_A_DRAFT` otherwise)                                   |
| `POST /organisations/:id/admins/:userId/resend-invite`            |                                                                                                                               | `{ inviteSent }`                                                                   |

#### Tenant directory

`GET /organisations` takes these optional query parameters:

| Parameter  | Values                                                                                               |
| ---------- | ---------------------------------------------------------------------------------------------------- |
| `search`   | Part of the name, tenant ID (`FEE-8831-N31`, `ID: FEE-8831-N31` works too) or slug; or the full UUID |
| `status`   | `draft`, `mfa_pending`, `active`, `suspended`                                                        |
| `sort`     | `createdAt` (default, newest first), `name`, `subscription`, `status`                                |
| `order`    | `asc` or `desc` (default `desc` for `createdAt`, `asc` otherwise)                                    |
| `page`     | from 1 (default 1)                                                                                   |
| `pageSize` | 1–100 (default 25)                                                                                   |

The response is `{ organisations, pagination: { page, pageSize, total, totalPages } }`. Each organisation (and `GET /organisations/:id`) has what the directory table shows:

| Column         | Field                                                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Tenant detail  | `initials` ("FEE"), `name`, `reference` (the "ID: FEE-8831-N31" tenant ID, generated on creation, never changes)               |
| Entitlements   | `entitlements: [{ key, label }]`, e.g. `{ key: "ld_library", label: "L&D Library" }` (`features` has the keys)                 |
| Subscription   | `subscription: { tier, tierLabel, billingCycle, renewalDate, renewalLabel }`; `renewalLabel` is `"Monthly"` or `"12 Jan 2027"` |
| Infrastructure | `infrastructure: { shardCount, activeShards }` ("Shards: 3 Active"); `activeShards` is 0 for drafts and suspended tenants      |
| Status         | `status` and `statusLabel`, below                                                                                              |

| `status`      | `statusLabel` | Meaning                                                               |
| ------------- | ------------- | --------------------------------------------------------------------- |
| `draft`       | Draft         | Saved from the setup form, not provisioned                            |
| `mfa_pending` | MFA Pending   | Provisioned, but no organisation admin has finished account setup yet |
| `active`      | Active        | Provisioned and an admin has set their password                       |
| `suspended`   | Suspended     | Deactivated (`isActive: false`); nobody in it can sign in             |

MFA does not exist yet, so `mfa_pending` currently means "the admin has not set their password from the invite". When MFA is added, finishing MFA enrolment will become part of the same check (`src/lib/organisationStatus.js`).

The tenant URL slug and the admin cannot change after provisioning. Reserved slugs (`www`, `api`, `admin`, `app`, and others) are rejected. Error codes: `SLUG_TAKEN`, `EMAIL_TAKEN`, `DRAFT_INCOMPLETE`, `ALREADY_PROVISIONED`, `NOT_A_DRAFT`.

### Subscription tiers and features

Each tier comes with default features; the super admin can tick or untick features per customer. The organisation stores its final feature list (`organisation.features`).

| Feature (`key`)                         | Enterprise Plus | Standard | Pilot / Trial |
| --------------------------------------- | :-------------: | :------: | :-----------: |
| AI Coaching (`ai_coaching`)             |        ✓        |          |       ✓       |
| L&D Library (`ld_library`)              |        ✓        |    ✓     |               |
| Assessments (`assessments`)             |        ✓        |    ✓     |       ✓       |
| Talent Assessment (`talent_assessment`) |        ✓        |          |               |
| Reports (`reports`)                     |        ✓        |    ✓     |       ✓       |
| Multi-BU (`multi_bu`)                   |        ✓        |          |               |
| SAML (`saml`)                           |        ✓        |          |               |

- Omitting `features` on create uses the tier's defaults. Sending `features` stores exactly those (duplicates removed, unknown keys rejected).
- Changing `subscriptionTier` without sending `features` resets the features to the new tier's defaults (the form does the same). Send `features` with the tier change to keep a custom selection.
- `GET /auth/me` returns `organisation.subscriptionTier` and `organisation.features`, so the app can hide modules the organisation does not have.
- Guard a module's routes with `requireFeature('<key>')` from `src/middleware/auth.js`; organisations without the feature get `403 FEATURE_NOT_ENABLED`.
- Defaults and the catalogue live in `src/lib/subscriptionTiers.js`.

### Super admin dashboard: `GET /api/v1/platform/overview`

One call returns everything on the dashboard. Optional query parameters: `months` (1–24, default 5) and `limit` (1–50, default 5).

```bash
curl -s "$API/platform/overview?months=5&limit=5" -H "Authorization: Bearer $TOKEN"
```

| Dashboard element                         | Response field                                                                                                             |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Active tenants, "+4 this week"            | `activeTenants.total`, `activeTenants.addedThisWeek` (provisioned in the last 7 days, not suspended)                       |
| Global user base                          | `globalUserBase.total` (active users in provisioned organisations; super admins excluded)                                  |
| Cross-tenant activity trend               | `activityTrend[]`: `{ month: "2026-07", label: "Jul", requests }`, oldest first; months with no data are `0`               |
| Top tenants by platform usage             | `topTenants[]`: `{ id, name, slug, initials, userCount, apiRequests24h, subscriptionTier, subscriptionTierLabel, status }` |
| "Open" (admin console) / "Full directory" | `GET /organisations/:id` / `GET /organisations`                                                                            |

"Activity" means authenticated API requests made by a tenant's users. `authenticate` counts them in memory per organisation per UTC hour (`src/lib/usageMeter.js`), and the counts are written to `tenant_usage_hourly` every 30 seconds and on shutdown. Super admin requests are not counted. Top tenants are sorted by requests in the last 24 hours, then by user count.

### Organisation: `/api/v1/roles` and `/api/v1/users`

| Method and path                 | Permission     | Body                                            | Result                                                        |
| ------------------------------- | -------------- | ----------------------------------------------- | ------------------------------------------------------------- |
| `GET /roles/permissions`        | `roles.view`   |                                                 | `{ permissions: [{ key, description }] }`                     |
| `GET /roles`, `GET /roles/:id`  | `roles.view`   |                                                 | `{ roles }` / `{ role }`, with `userCount`                    |
| `POST /roles`                   | `roles.manage` | `{ name, description?, permissions[] }`         | `201 { role }`                                                |
| `PATCH /roles/:id`              | `roles.manage` | `{ name?, description?, permissions? }`         | `{ role }`                                                    |
| `DELETE /roles/:id`             | `roles.manage` |                                                 | `204`                                                         |
| `GET /users`, `GET /users/:id`  | `users.view`   |                                                 | `{ users }` / `{ user }`, with `status` `invited` or `active` |
| `POST /users`                   | `users.manage` | `{ email, firstName, lastName, roleId }`        | `201 { user, inviteSent }`                                    |
| `PATCH /users/:id`              | `users.manage` | `{ firstName?, lastName?, roleId?, isActive? }` | `{ user }`                                                    |
| `POST /users/:id/resend-invite` | `users.manage` |                                                 | `{ inviteSent }`                                              |

## Scripts

| Script                            | What it does                                          |
| --------------------------------- | ----------------------------------------------------- |
| `npm run dev`                     | Start with nodemon                                    |
| `npm start`                       | Start without auto-restart                            |
| `npm test` / `npm run test:watch` | Run the Vitest + Supertest suite (uses DATABASE_URL)  |
| `npm run lint` / `npm run format` | ESLint / Prettier                                     |
| `npm run db:migrate`              | Create and apply a new migration after editing schema |
| `npm run db:deploy`               | Apply existing migrations (CI / production)           |
| `npm run db:studio`               | Open Prisma Studio                                    |
| `npm run user:create-super-admin` | Create or reset the platform super admin              |

## Project structure

```
src/
  server.js              # starts HTTP server, graceful shutdown
  app.js                 # builds the Express app (middleware, routes, errors)
  config/env.js          # validated environment config (Zod); fails fast if invalid
  lib/                   # shared: logger, prisma, jwt, permissions catalogue, mailer, invites
  middleware/            # auth (authenticate, requirePermission, requireSuperAdmin), validate, errorHandler
  utils/AppError.js      # expected errors -> consistent JSON responses
  routes/index.js        # mounts feature modules under /api/v1
  modules/<feature>/     # one folder per BCMS module: routes, controller, service
prisma/
  schema.prisma          # data model (models added per module)
  migrations/            # 0_init enables the pgvector extension
prisma.config.js         # Prisma 7 config (datasource URL from .env)
tests/                   # Vitest + Supertest
```

### Adding a feature module

Create `src/modules/<name>/` with:

- `<name>.routes.js`: Express router; attach `validate({ body, query, params })` with Zod schemas
- `<name>.controller.js`: HTTP layer (read `req`, call the service, send the response)
- `<name>.service.js`: business logic and Prisma queries; throw `AppError` for expected failures

Then mount the router in `src/routes/index.js`.

### Error format

Every error response has the same shape:

```json
{ "error": { "code": "NOT_FOUND", "message": "...", "details": [] }, "requestId": "..." }
```

Unexpected errors return `500 INTERNAL_SERVER_ERROR` without leaking internals. Each response carries an `x-request-id` header that matches the logs.

## Deploying to Railway

`railway.json` configures the service:

- **Build:** `npm install`, which runs `prisma generate`. No database is needed at build time.
- **Pre-deploy:** `npm run db:deploy` applies any new migrations before the new version starts. If a migration fails, the deploy stops and the old version keeps running.
- **Start:** `npm start`. Railway checks `/api/v1/health` before switching traffic.

Set these variables on the API service (Railway > service > Variables):

| Variable         | Value                                                                 |
| ---------------- | --------------------------------------------------------------------- |
| `DATABASE_URL`   | `${{Postgres.DATABASE_URL}}` (reference to the Postgres service)      |
| `JWT_SECRET`     | A new random value, 32+ characters (not the one in your local `.env`) |
| `NODE_ENV`       | `production`                                                          |
| `SMTP_URL`       | Your SMTP server, e.g. `smtps://user:password@smtp.example.com:465`   |
| `APP_URL`        | The web app's public URL (invite links point here)                    |
| `MAIL_FROM`      | Optional; defaults to `BICMAS <no-reply@bicmasinstitute.com>`         |
| `JWT_EXPIRES_IN` | Optional; defaults to `1h`                                            |

Railway sets `PORT` itself. In production the app refuses to start without `DATABASE_URL`, `JWT_SECRET` and `SMTP_URL`, and the error lists what is missing.

## Notes

- Prisma 7 uses the `prisma-client-js` generator (plain JavaScript output) and the `@prisma/adapter-pg` driver adapter.
- **Database URL:** locally, use Railway's public URL (`DATABASE_PUBLIC_URL`, host `*.proxy.rlwy.net`). When the API is deployed on Railway, set `DATABASE_URL` to `${{Postgres.DATABASE_URL}}` (the private `postgres.railway.internal` host only resolves inside Railway).
- **pgvector:** the `0_init` migration runs `CREATE EXTENSION vector`. Railway's standard Postgres image may not include pgvector; if the migration fails, deploy Railway's pgvector Postgres template instead.
- **CORS:** every origin is allowed (`Access-Control-Allow-Origin: *`). Cookies are not allowed with a wildcard origin, so clients should send auth tokens in the `Authorization` header.
