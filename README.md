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

For the organisation admin endpoints, `npm run seed:org-admin` creates a ready-to-use organisation and admin, and [docs/curl-org-admin.md](docs/curl-org-admin.md) walks through every endpoint with it.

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

### Password reset, sign-out, sign-in codes and Microsoft sign-in

| Endpoint                                                                             | What it does                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /auth/forgot-password { email }`                                               | Emails a reset link (`APP_URL/reset-password?token=…`, valid `RESET_TTL_MINUTES`, default 60). Same answer whether or not the email exists.                                                                                                                                                    |
| `POST /auth/reset-password { token, password }`                                      | Sets the new password. Every token issued before it stops working.                                                                                                                                                                                                                             |
| `POST /auth/logout { everywhere? }`                                                  | 204. Cancels this access token; with `everywhere: true`, all of the user's tokens.                                                                                                                                                                                                             |
| `POST /auth/mfa/verify { mfaToken, code }` or `{ mfaToken, backupCode }`             | When the organisation requires a code, `/auth/login` answers `{ mfaRequired: true, mfaToken, expiresIn, delivery, resendAfter }` and emails a 6-digit code. Verifying returns the normal login response. 5 wrong codes end the sign-in. A backup code works once in place of the emailed code. |
| `POST /auth/mfa/resend { mfaToken }`                                                 | A new code, at most every 30 seconds and 5 times.                                                                                                                                                                                                                                              |
| `GET/POST /auth/mfa/backup-codes`                                                    | Signed in. `POST { password }` makes 10 single-use backup codes (`XXXX-XXXX-XXXX`), shown once and replacing any earlier ones; `GET` returns `{ total, remaining, createdAt }`.                                                                                                                |
| `GET /auth/microsoft/start?org=<slug>` or `?email=`                                  | `{ url }` for Microsoft sign-in (`&redirect=true` for a 302).                                                                                                                                                                                                                                  |
| `POST /auth/microsoft/callback { code, state }`                                      | The web app's callback page posts what Microsoft returned. Signs in an existing, active user of that organisation whose Microsoft account is in the organisation's tenant. The first sign-in links the Microsoft account.                                                                      |
| `GET /org/sso`, `PUT /org/sso { microsoft?: { enabled?, tenantId? }, mfaRequired? }` | Org admin only. `tenantId` is the Entra ID Directory (tenant) ID.                                                                                                                                                                                                                              |

Microsoft sign-in needs one multi-tenant Entra ID app registration for BICMAS: set `MICROSOFT_CLIENT_ID` and `MICROSOFT_CLIENT_SECRET`, and register the redirect URI `MICROSOFT_REDIRECT_URI` (default `APP_URL/auth/microsoft/callback`). Without them `/auth/microsoft/*` answers 503 `SSO_UNAVAILABLE`. `GET /tenants/:slug` returns `signIn.microsoft` so the sign-in page knows whether to show the button.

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

Permissions live in [`src/lib/permissions.js`](src/lib/permissions.js): `users.view`, `users.manage`, `roles.view`, `roles.manage`, `structure.view`, `structure.manage`. Add new ones there as modules are built; Organisation Admins get them automatically.

Guard rails:

- Nobody can create, edit or assign a role that grants more than they hold, and only Organisation Admins can make someone an Organisation Admin.
- Users cannot change their own role or deactivate themselves.
- An organisation always keeps at least one active Organisation Admin (`409 LAST_ADMIN`).
- A role still assigned to users cannot be deleted (`409 ROLE_IN_USE`).

Organisation users are not emailed: `POST /users` and `POST /users/:id/resend-invite` return the single-use set-password link as `inviteUrl`, and whoever invited them copies it and sends it themselves. Resending issues a new link and the earlier one stops working. Organisation admins (provisioned by a super admin) still get an email with their link. Without `SMTP_URL` (local dev) that email, including the link, is written to the server log instead. If it fails to send, the response has `"inviteSent": false` and the invite can be resent.

#### Emails

Every email is branded HTML with a plain-text version (templates in `src/lib/emailTemplates.js`):

| When                                                        | Subject                                | Contains                                                                      |
| ----------------------------------------------------------- | -------------------------------------- | ----------------------------------------------------------------------------- |
| An organisation is provisioned (or its admin invite resent) | "Acme Ltd is ready on BICMAS"          | Organisation name, tenant ID, tenant URL, plan, features, set-password button |
| An organisation admin invites someone (or resends)          | "You're invited to Acme Ltd on BICMAS" | Organisation, the role they were given, set-password button                   |

Sending gives up after about 10–20 seconds if the SMTP server cannot be reached, so provisioning never hangs; the organisation is still created and the response says `"inviteSent": false`.

To check the SMTP settings, sign in to the server and send yourself a test email (add `--provisioned` to get a sample "organisation is ready" email):

```bash
npm run mail:test -- you@example.com
npm run mail:test -- you@example.com --provisioned
```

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
- Guarded so far: `assessments` covers `/manager/*` and `/me/capabilities`. Organisation structure, job roles (including AI profile generation), roles and users are part of every plan and are not gated.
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
| `POST /users`                   | `users.manage` | `{ email, firstName, lastName, roleId }`        | `201 { user, inviteSent: false, inviteUrl }`                  |
| `PATCH /users/:id`              | `users.manage` | `{ firstName?, lastName?, roleId?, isActive? }` | `{ user }`                                                    |
| `POST /users/:id/resend-invite` | `users.manage` |                                                 | `{ inviteSent: false, inviteUrl }`                            |

### Organisation structure: `/api/v1/org`

The HR Admin's structure screens. Everything is scoped to the signed-in user's organisation; super admins get 403.

| Endpoint                       | Permission         | Body                             | Response                                                        |
| ------------------------------ | ------------------ | -------------------------------- | --------------------------------------------------------------- |
| `GET /org/overview`            | `structure.view`   |                                  | the overview, below                                             |
| `GET /org/departments?search=` | `structure.view`   |                                  | `{ departments }`, each with counts and health                  |
| `GET /org/departments/export`  | `structure.view`   |                                  | CSV file download                                               |
| `GET /org/departments/:id`     | `structure.view`   |                                  | `{ department }` with its job `roles`                           |
| `POST /org/departments`        | `structure.manage` | `{ name, shortName?, isCore? }`  | `201 { department }`; `409 DEPARTMENT_EXISTS`                   |
| `PATCH /org/departments/:id`   | `structure.manage` | `{ name?, shortName?, isCore? }` | `{ department }`                                                |
| `DELETE /org/departments/:id`  | `structure.manage` |                                  | `204`; `409 DEPARTMENT_IN_USE` unless it has no roles or people |

`name` is 2–80 characters and unique in the organisation, ignoring case. `shortName` (up to 20) is the chart label, e.g. "Finance" for "Finance & Accounting"; `label` in responses is `shortName` or else `name`.

`GET /org/overview` returns what the overview screen shows:

```json
{
  "generatedAt": "2026-12-04T10:00:00.000Z",
  "totals": {
    "departments": 12,
    "roles": 148,
    "approvedProfiles": 112,
    "awaitingApproval": 36,
    "draftProfiles": 0,
    "workforce": 2450
  },
  "profileDistribution": [
    {
      "departmentId": "…",
      "name": "Finance & Accounting",
      "label": "Finance",
      "approved": 6,
      "pending": 9,
      "draft": 3,
      "total": 18
    }
  ],
  "structureHealth": {
    "approvedProfilesPercent": 75,
    "employeeRoleMappingPercent": 92,
    "mappedEmployees": 2254
  }
}
```

| Figure                       | How it is counted                                                                                     |
| ---------------------------- | ----------------------------------------------------------------------------------------------------- |
| Total departments            | All departments                                                                                       |
| Total defined roles          | Active job roles                                                                                      |
| Approved / pending / draft   | Job role profile status: `approved` + `published` / `awaiting_review` / `draft` + `changes_requested` |
| Total workforce              | Employees not removed                                                                                 |
| Roles with approved profiles | approved ÷ roles                                                                                      |
| Employee-role mapping        | employees whose mapping is `aligned` ÷ workforce                                                      |

Percentages are rounded down, so 100% always means all. `profileDistribution` lists every department in name order, including empty ones. A department's `healthPercent` is the share of its roles with an approved profile, and `teamSize` counts its current employees.

### Job roles: `/api/v1/job-roles`

Positions in departments, each with a skills profile: the "Create New Role" form, the Roles Directory and the Build Role Skills Profile screen. Not to be confused with access roles at `/roles`. Same permissions as the structure screens.

| Endpoint                                                                         | Permission         | Body                                                                                                                                 | Response                                                                                    |
| -------------------------------------------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `GET /job-roles?search=&departmentId=&status=&includeInactive=true&sort=&order=` | `structure.view`   |                                                                                                                                      | `{ jobRoles, summary }`                                                                     |
| `GET /job-roles/:id`                                                             | `structure.view`   |                                                                                                                                      | `{ jobRole }` with `jobDescription`, knowledge sources and `skills`                         |
| `POST /job-roles`                                                                | `structure.manage` | `{ title, departmentId, overview? }`                                                                                                 | `201 { jobRole }`; `409 JOB_ROLE_EXISTS`; `422 DEPARTMENT_NOT_FOUND`                        |
| `POST /job-roles/bulk`                                                           | `structure.manage` | `{ roles: [{ title, departmentId, overview?, skills?: [{ name, category, requiredLevel? }] }] }` (1–500 roles, up to 50 skills each) | `201 { jobRoles, created }`; `422 ROLES_INVALID` with `details.rows`; `409 JOB_ROLE_EXISTS` |
| `PATCH /job-roles/:id`                                                           | `structure.manage` | `{ title?, departmentId?, overview?, jobDescription?, useInternalFramework?, useIndustryStandards?, isActive? }`                     | `{ jobRole }`                                                                               |
| `POST /job-roles/extract-text`                                                   | `structure.manage` | multipart `file` (PDF, DOCX, TXT, up to 10 MB)                                                                                       | `{ fileName, characters, text }`; `415`, `413`, `422 NO_TEXT_FOUND`                         |
| `POST /job-roles/:id/profile/generate`                                           | `structure.manage` | same fields as PATCH (except `isActive`), all optional                                                                               | `{ jobRole }`; `422`, `502`/`503` from the AI service                                       |
| `DELETE /job-roles/:id`                                                          | `structure.manage` |                                                                                                                                      | `204`; `409 JOB_ROLE_IN_USE` if employees were ever mapped to it                            |

- `title` is 2–120 characters and unique within its department, ignoring case. `overview` is the role objective (optional, up to 4000). `jobDescription` is up to 50,000 characters.
- `status`: `not_profiled` (new roles), `draft`, `awaiting_review`, `changes_requested`, `approved`, `published`. `profile` says which overview bar the role counts in; `not_profiled` and `changes_requested` count as `draft`.
- `coverage: { approved, total }` is the "Skill profile coverage" column: approved skills out of all skills in the profile.
- `summary` holds the Roles Directory cards for all active roles, whatever the filters: `totalRoles`, `approvedProfiles` (approved + published), `awaitingReview`, `notProfiled`, plus `draft` and `changesRequested`.
- `sort` is `title` (default), `department`, `employeeCount` or `updatedAt` ("Last updated"); `order` is `asc` (default) or `desc`. Lists hide deactivated roles unless `includeInactive=true`.
- `POST /job-roles/bulk` (the Roles Directory's Bulk Upload) is all or nothing: every row is checked first, and if any has a problem nothing is created and `details.rows` lists `{ row, title, problems }` (rows counted from 1). A role with skills starts as a `draft` with them accepted; one without starts `not_profiled`. Library skills take the library's name and code, and with the `library_only` rule every skill must be in the library. A skill's `requiredLevel` can be left out; the profile can't be submitted until each has one.
- Upload JD: `extract-text` returns the file's text for the paste box. The file is not stored. Scanned PDFs have no text layer and return `422 NO_TEXT_FOUND`.
- Generate & Review: saves the fields sent, then calls the AI service. The title and department are enough to generate from; it needs at least one knowledge source (`422 KNOWLEDGE_SOURCE_REQUIRED`). On success the role's skills are replaced, the role becomes `draft` and `profileGeneratedAt` is set. If the role has no objective or job description, the one the AI service suggests is saved in its place; what someone wrote is never replaced. If the AI service fails, the fields stay saved and the old skills are kept. Without `AI_SERVICE_URL` it returns `503 AI_UNAVAILABLE`.

The AI service is called at `POST {AI_SERVICE_URL}{AI_PROFILE_GENERATE_PATH}` (default path `/v1/role-profiles/generate`), with the signed-in user's own token (`Authorization: Bearer <token>`), which the AI service checks against `GET /auth/me`:

```json
{
  "tenant_id": "…",
  "role": {
    "id": "…",
    "title": "Cyber Security Analyst",
    "department": "Information Technology",
    "objective": "Monitors threat landscape…"
  },
  "job_description": "…",
  "knowledge_sources": { "internal_framework": true, "industry_standards": true }
}
```

It should answer `{ "skills": [{ "skill_id", "name", "category", "description", "required_level", "weight", "source" }], "objective", "job_description" }` (`requirements` instead of `skills`, and `skill_name` instead of `name`, are accepted; only the name is required). `objective` and `job_description` are optional: when the request's `role.objective` or `job_description` is empty, the AI service may write one, and BCMS saves it (up to 4,000 and 50,000 characters). The mapping is in `src/lib/aiService.js`, so a different contract from the AI developer only changes that file.

The AI service reads data back from `/api/ai/v1` (`src/modules/ai`), also with the user's token: `/me`, `/employees/:id`, `/employees/:id/capabilities`, `/managers/:id/direct-reports`, `/org/units`, `/roles/:id`, `/roles/:id/profile`, `/skills/:skillId`, `/development-plans?employee_id=`, `/development-plans/:id`, `/learning/catalogue`, `/learning/catalogue/:id`, `/employees/:id/learning-records`, `/framework/levels`, `/skills`, `/roles`, `/employees/:id/assessment-history`, `/employees/:id/performance-summary`, `/evidence/:id` and `/files/:id/content`, where "role" means job role. Records the user may not see answer `404`. `/skills/:skillId` (BE-022) takes a URL-encoded `skillKey` (`ref%3Ascty`, `name%3Acustomer%20focus`) and answers the skill from the skills library, or else from a job role profile, with the organisation's level framework as its `levels`. Where a library skill describes a level itself, its own label, description and indicators are used (indicator ids `<skillKey>#L<level>.<n>`); otherwise the level has one indicator, `"<skill>: <level description>"`, with id `<skillKey>#L<level>`. Skill ids there are the same `skillKey` used by the Manager Hub, so they stay the same when a profile is regenerated. `/employees/:id/capabilities` also needs the `assessments` feature.

**API description (BE-090).** `GET /api/ai/v1/openapi.json` describes every `/api/ai/v1` route as OpenAPI 3.1, with no sign-in needed (cached for 5 minutes). Each operation names its BE-xxx id, path and query parameters, the feature or permission it needs (`x-bcms-feature`, `x-bcms-permission`), its error answers (`{ error: { code, message, details? } }`) and the schema of its answer. The document is built from Zod schemas in `src/modules/ai/ai.openapi.js`, and every `/api/ai/v1` answer in BCMS's own tests is checked against them (`tests/aiAnswers.setup.js`), so a test fails if an answer gains, loses or changes a field the document does not show. When you change an AI answer, change its schema there too. The AI service checks the document against its own types with `python -m cfp_ai.integrations.backend.openapi_check openapi.json`.

**Signing keys (BE-001).** Tokens BCMS issues for the AI service (exchanged user tokens, service tokens and candidate tokens) are signed with their own EC P-256 key, `AI_SIGNING_KEY` (ES256), not with `JWT_SECRET`; people's sign-in tokens do not change. `GET /api/ai/v1/.well-known/jwks.json` publishes the public half, with no sign-in needed (cached for 10 minutes): `{ keys: [{ kty: "EC", crv: "P-256", x, y, kid, use: "sig", alg: "ES256" }] }`, where `kid` is the key's RFC 7638 thumbprint and each token names it in its header. Tokens carry `iss` = `AI_TOKEN_ISSUER` (default `bcms`). Until `AI_SIGNING_KEY` is set, the list is empty and the endpoints that issue these tokens answer `503 AI_TOKENS_UNAVAILABLE`. A key that is not an EC P-256 private key stops BCMS at startup. To replace the key, move the old one to `AI_SIGNING_KEY_PREVIOUS`: its public half stays published and tokens it signed are still accepted until they expire, but only the new key signs.

**Tokens for the AI service (BE-002, BE-003).** `POST /api/ai/v1/oauth/token` (form-encoded, or JSON) issues tokens signed with `AI_SIGNING_KEY`, for the AI service only: it needs `AI_CLIENT_ID` and `AI_CLIENT_SECRET`, in the form (`client_id`, `client_secret`) or as HTTP Basic. Answers are `{ access_token, token_type: "Bearer", expires_in, issued_token_type?, scope? }` with `Cache-Control: no-store`; errors follow OAuth (`{ error, error_description }`: `400 invalid_request | invalid_grant | invalid_scope | invalid_target | unsupported_grant_type`, `401 invalid_client`, `503 temporarily_unavailable` until the key and client are set). Requests are audited like sign-ins.

- **Token exchange (BE-002, RFC 8693):** `grant_type=urn:ietf:params:oauth:grant-type:token-exchange`, `subject_token=<the user's BCMS token>`, `subject_token_type=urn:ietf:params:oauth:token-type:access_token`, optional `audience` (must be `AI_API_AUDIENCE`, default `bcms`). The user's token is checked as at every sign-in. The new token acts as that user on `/api/ai/v1` with the same permissions, for at most 15 minutes and never past the user's own token, and stops working the moment the user's own token would: signed out, password changed, account or organisation deactivated, support session ended. It is not accepted on `/api/v1`.
- **Client credentials (BE-003):** `grant_type=client_credentials`, `tenant_id=<organisation id>`, optional `scope` (`ai.reference.read`, `ai.events.write`; default both). Gives a 15-minute service token for one active organisation. Each request with it must send `X-Tenant-ID: <that organisation>` (`403 TENANT_MISMATCH` otherwise), and it may only call the routes listed in `SERVICE_ROUTES` (`src/modules/ai/ai.routes.js`) with the scope each needs: `GET /skills` (BE-021), `GET /roles` (BE-025, every job role in the organisation) and `GET /tenants/:id/entitlements` (BE-005), all `ai.reference.read`. The OpenAPI document marks them with `x-bcms-service-scope`. Anything else answers `403 SERVICE_TOKEN_NOT_ALLOWED` or `403 INSUFFICIENT_SCOPE`: nothing about people is readable without a user.

**AI features (BE-005).** `GET /api/ai/v1/tenants/:id/entitlements` gives `{ ai_coaching, ai_dev_plans, ai_talent_assessment, ai_monthly_token_budget }` for the caller's own organisation, with a service token or a user's token (`403 TENANT_MISMATCH` for any other organisation). `ai_coaching` is the AI Coaching feature, `ai_dev_plans` the L&D Library (which includes development plans) and `ai_talent_assessment` Talent Assessment. BCMS keeps no AI token budget, so `ai_monthly_token_budget` is `null`.

**Assessment library (BE-064).** `GET /api/ai/v1/talent/library?updated_since=&limit=&cursor=` gives the organisation's recruitment assessment library as `{ items, next_cursor }`, one item per question of every assessment that is not retired, in pages of up to 200 ordered by question id, for the AI service to index and to avoid drafting duplicates. Each item is `{ id, title, type, skill_id, skill_name, target_level, content, reusable_role_ids, scenario_id, assessment_id, assessment_status, updated_at }`: `type` is `situational_judgement`, `scenario` for a written answer, or `ai_roleplay`; `skill_id` is the competency's name key (`name:<competency>`); `content` is `{ stem, options: [{ option_key, text }] }` or, for a written question or role-play, `{ stem, rubric }`, never the answer key; `reusable_role_ids` are the assessment's linked job roles; `scenario_id` is a role-play's scenario (otherwise `null`); `target_level` is `null`. `updated_since` matches a question or its assessment changing. It needs the Talent Assessment feature and `recruitment.view` or `recruitment.manage`, or a service token with `ai.reference.read`.

**Talent insights (BE-066).** `GET /api/ai/v1/talent/insights?from=&to=&vacancy_id=&role_id=` gives summary figures for the AI service's talent-insights questions, for a period (`from` and `to`, ISO date-times; default the last 90 days). Counts and averages only, never a person, an answer or a name:

- `recruitment`: the applications made in the period (`applications`, `by_status`), how many were sent, submitted and scored an assessment, the `average_score` (0-100) and the `pass_rate` (percent at or above the vacancy's pass mark), overall and per vacancy (`vacancies`, with `pass_mark`). Needs `recruitment.view` or `recruitment.manage`.
- `talent_assessments` (`given`, `by_status`, `by_type`) for employee assessments given in the period, and `skill_gaps`: per skill, the rubric rows an assessor scored (`scored`), how many scored below the required level (`below_required`) and the `average_gap` (required level minus score; above 0 is a gap), largest first. Needs `assessments.view` or `assessments.manage`, and is left out with `vacancy_id`.

`role_id` narrows both to a job role; `vacancy_id` narrows recruitment to one vacancy. A section the caller may not see is `null`. An average, rate or `below_required` over fewer than `min_group_size` (3) people is `null`, so a small group cannot be read back to one person. It needs the Talent Assessment feature.

**Events for the AI service (BE-080).** With `AI_EVENTS_URL` (the AI service's `POST /v1/events`) and `AI_WEBHOOK_SECRET` (its `WEBHOOK_SECRET`) set, BCMS tells the AI service when something it caches or acts on changes. Each event is `{ event_id, type, tenant_id, occurred_at, subject: { type, id }, data }`, with ids and states only (the AI service re-reads BCMS for the facts), sent as JSON with `X-CFP-Timestamp` (Unix seconds) and `X-CFP-Signature: sha256=<hex HMAC-SHA256 of timestamp + "." + body>`. Events are kept in `ai_events` and sent every few seconds, at least once (the AI service ignores repeats of an `event_id`), retrying 5xx, 408, 429 and network errors with back-off from 30 seconds to 6 hours, up to 20 tries; any other answer stops the retries (`failed_at`, `last_error`). Delivered events are deleted after a week. Recording an event never fails the change that caused it.

| Event                                                  | When                                                                                          |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| `framework.skill.published`, `framework.skill.updated` | A library skill is published, or changed; the level framework changes                         |
| `role.profile.published`                               | A job role's skills profile is published (approved, or on submission)                         |
| `learning.catalogue.updated`                           | A learning resource is added or changed                                                       |
| `talent.library.updated`                               | A library assessment is approved, retired, or its revision discarded                          |
| `employee.role.changed`                                | An employee's job role changes                                                                |
| `capability.verified`                                  | A reviewer or manager verifies skill levels                                                   |
| `assessment.cycle.completed`                           | A cycle's results are released (one per employee)                                             |
| `evidence.submitted`                                   | Evidence is added to a capability assessment                                                  |
| `learning.record.completed`                            | Training is marked completed                                                                  |
| `talent.assessment.submitted`                          | An employee submits a talent assessment                                                       |
| `development_plan.created`, `development_plan.updated` | A plan is created (with its `source`, so the AI service can confirm its draft) or adjusted    |
| `tenant.entitlements.changed`                          | A platform admin changes an organisation's features or deactivates it                         |
| `employee.deleted`                                     | An employee is removed: BCMS keeps the record, the AI service erases what it holds about them |

**Events from the AI service (BE-081).** `POST /api/ai/v1/integrations/ai/events` `{ event_id, type, tenant_id, occurred_at, subject, data }` -> 202 `{ accepted: true, duplicate }`, only with a service token that has `ai.events.write` (a person's token: 403 `SERVICE_TOKEN_REQUIRED`). `type` is `coaching.session.completed`, `ai.recommendation.available` or `ai.job.failed`; `tenant_id` must be the token's organisation (403 `TENANT_MISMATCH`), and an `Idempotency-Key` header, if sent, must be the `event_id`. Each event is kept once per `event_id` in `ai_inbound_events` (a repeat answers `duplicate: true`), with the employee it names when they are one of the organisation's. A `coaching.session.completed` must carry `{ employee_id, session_id, scenario_id, skill_ids, practice_score (0-100), duration_s, completed_at }` for an employee of the organisation (422 `UNKNOWN_EMPLOYEE`); it is a practice signal and never changes a verified level. `ai.job.failed` is also logged. Nothing is shown to people yet.

**AI coaching scenarios (BE-082).** A learning resource may be linked to one of the AI service's coaching scenarios: `scenarioId` (up to 200 characters, `null` to unlink) on `POST` and `PATCH /api/v1/learning/resources`, shown on the resource. In the AI catalogue (`/api/ai/v1/learning/catalogue`) such a resource has `kind: "ai_coaching"` and its `scenario_id`.

**AI role-plays in assessments (BE-082, BE-006, BE-060, BE-062).** An organisation assessment question may be an AI role-play: `responseType: "AI_ROLEPLAY"` with the AI service's `scenarioId` and a marking guide (`rubric`, 10+ characters), and no options, on `POST` and `PATCH /api/v1/org-assessments/:id/questions`. It is not in the response types of `GET /assessment-templates/options` (the app has no screen for it yet) and master templates do not take it. The person talks with the scenario in the AI service, which sends the transcript to BCMS; the transcript, as text, is the answer, marked 0-5 by a person like a written answer.

- **Candidate token (BE-006):** `POST /api/ai/v1/talent/invites/:invite_token/session` (no sign-in) takes the candidate's assessment link token while their attempt is running (started, not submitted, within its time) and answers `{ access_token, token_type: "Bearer", expires_in, assessment_id }`. The token is signed with `AI_SIGNING_KEY` and lasts until the attempt's time (with extra time and grace) runs out, an hour at most. Its claims: `sub: "candidate:<attempt id>"`, `tenant_id`, `roles: ["candidate"]`, `scope: "assessment:<attempt id>"`, and audience `AI_API_AUDIENCE` plus `AI_SERVICE_AUDIENCE` when set. It needs the organisation to have the Talent Assessment feature (404 otherwise), and can call only BE-060 and BE-062 for that attempt (others: 403 `CANDIDATE_TOKEN_NOT_ALLOWED`).
- **The attempt (BE-060):** with a candidate token, `GET /api/ai/v1/talent/assessments/:id` gives the candidate's own attempt as `type: "recruitment"`, `subject: { type: "candidate", id: <application id> }`, the vacancy's job role and its approved skills as the rubric, with no scores. 409 `NO_JOB_ROLE` when the vacancy has no job role.
- **The transcript (BE-062):** `POST /api/ai/v1/talent/assessments/:id/responses` `{ library_item_id, item_type: "ai_roleplay", transcript: [{ role, text, created_at }], roleplay_id, started_at, ended_at, source }` -> 201 `{ library_item_id, roleplay_id, received_at }`. With a candidate token, for their running attempt; with an employee's own token (or one exchanged for them), for their open talent assessment. The question must be an AI role-play of the assessment as given (422 `UNKNOWN_ITEM` or `NOT_A_ROLEPLAY`). A later transcript for the same question replaces the earlier one; after submission, 409. BCMS keeps the transcript as sent (`roleplays`) and its text as the answer, shown for marking with the written answers.

**Framework, skills, roles, history, goals and evidence (BE-020, 021, 025, 026, 031, 032, 070, 071).** Lists answer `{ items, next_cursor }`; the paged ones take `limit` (up to 200, default 100) and `cursor` and are ordered by id.

- `GET /framework/levels` (BE-020): the organisation's level framework, `{ level, label, description }` for levels 1–7, its own wording where set, otherwise SFIA's. Anyone may read it.
- `GET /skills?status=&q=&category=&updated_since=&limit=&cursor=` (BE-021, BE-026): the skills library, each skill in the same shape as `/skills/:skillId`. Anyone may read it. `status` is `draft`, `published` or `archived` (a retired library skill); library skills are never `awaiting_review`, so that answers no items. `q` searches name and description, `category` matches ignoring case. A skill's levels come from the level framework, so if the organisation changed after `updated_since`, every skill is returned.
- `GET /roles?status=&updated_since=&limit=&cursor=` (BE-025): job roles in the same shape as `/roles/:id`. With `structure.view`, every one; otherwise the caller's own job role and their direct reports'. `status` uses the AI service's names (`draft` covers not profiled and draft).
- `GET /employees/:id/assessment-history` (BE-031, `assessments` feature): one row per skill per capability assessment, newest cycle first: `{ cycle_id, skill_id, skill_name, self_rating, manager_rating, final_level, completed_at }`. Only assessments the caller may see, as in the app (the employee, their reviewers, `assessments.view` or `.manage`). The employee gets no `manager_rating` until results are released; `final_level` and `completed_at` are set on release. A level of 0 is `null`.
- `GET /employees/:id/performance-summary` (BE-032): the employee's active and completed goals, to someone who may see the employee: `{ employee_id, period: "current", visibility: "summary", goals: [{ title, status, rating: null }], overall_rating: null, withheld_fields: [], as_of }`. Completed goals are `achieved`; active ones past their due date `at_risk`, with progress `on_track`, else `not_started`; cancelled ones are left out. BCMS keeps no performance ratings, and goal descriptions and progress notes are never sent.
- `GET /evidence/:id` (BE-070, `assessments` feature): a piece of assessment evidence, `{ id, employee_id, assessment_id, skill_id, skill_ids, title, kind, note, file, files, status, submitted_at }`. Evidence can back several skills and hold several files: `skill_id` and `file` (`{ id, name, mime, size }`) are the first of each. `status` is the reviewer's decision on the first skill (`awaiting_review`, `verified`, `more_evidence`, `not_verified`); before release the employee sees only `more_evidence`.
- `GET /files/:id/content` (BE-071, `assessments` feature): an evidence file's content, streamed with its type and name. Both evidence routes answer `404` to anyone who may not see the assessment.

**Learning (BE-040 … BE-042, the L&D Library feature).** `GET /api/ai/v1/learning/catalogue?skill_id=&status=active|retired&updated_since=&limit=&cursor=` gives the organisation's learning library as `{ items, next_cursor }`, in pages of up to 200 ordered by id (`next_cursor` is the last id when there is more). Everyone in the organisation may read it, as at `GET /learning/resources`. `skill_id` is a comma-separated list of skillKeys; a resource matches if it develops any of them. Each item is `{ id, title, description, kind, provider, format, duration_minutes, skill_ids, target_levels, tags, status, scenario_id, updated_at }`: `kind` is the resource's type, `target_levels` its level if set, `status` `active` or `retired`. `GET /api/ai/v1/learning/catalogue/:id` gives one, retired ones included. `GET /api/ai/v1/employees/:id/learning-records` gives the employee's training plan, newest first, to someone who may see the employee: `{ id, record_type, source, catalogue_item_id, title, provider, skill_ids, status, progress_pct, started_at, completed_at, expires_at, due_date }`. Training from the library has `source: "catalogue"` and `record_type` `workshop` or `course`; training entered by hand is `external`. Statuses map `assigned` to `enrolled`, `cancelled` to `withdrawn`, and keep `in_progress` and `completed`.

Reviewing the generated skills (approve, edit, submit for review) and employees have no endpoints yet; they come with those screens.

### Development plans from the AI (BE-050 … BE-053)

When the employee's line manager or HR (`learning.manage`) accepts a development plan the AI service drafted, the app saves it with `POST /api/v1/development-plans` (BE-052); an accepted adjustment goes to `PATCH /api/v1/development-plans/:id` (BE-053). Both need the `ld_library` feature and `learning.manage`, or being the employee's line manager (`403 NOT_THEIR_MANAGER`). Bodies use the AI service's snake_case names, and both answer `{ plan }` in the same shape the AI service reads.

- **Saving a plan:** `{ employee_id, owner_id?, role_id?, role_profile_version?, start_date, end_date, objectives?, goals: [{ skill_id, from_level, to_level, priority?, objective, due_date?, expected_outcomes?, success_indicator_ids?, milestones?, actions: [{ type, title, description?, catalogue_item_id?, scenario_id?, due_date? }] }], source?: { type: "ai" | "ai_edited" | "manual", draft_id, model, prompt_version } }`.
  - Each goal becomes a `Goal` with `planId` (titled "Reach level 4 in Customer focus"), so it also shows on the employee's growth page. `skill_id` must be a skill in the employee's role profile or the skills library (`422 UNKNOWN_SKILL`).
  - An action with a `catalogue_item_id` must name an active learning resource (`422 CATALOGUE_ITEM_NOT_FOUND`); it also gets a training item, so it shows on the Training Plan and its progress comes from there.
  - The employee's previous active plan becomes `archived`; its goals and training stay as they are. The employee gets a notification.
- **Adjusting a plan:** `{ changes: [{ op, goal_ref, action_ref?, goal?, action?, reason }], source? }`, applied in order, all or none. `op` is `add_goal`, `update_goal`, `remove_goal`, `add_action`, `update_action`, `remove_action` or `mark_goal_complete`. `goal_ref` and `action_ref` are ids in the plan (`422 UNKNOWN_GOAL`, `UNKNOWN_ACTION`); for `add_goal`, `goal_ref` is the new goal's key. New actions are dated `due_in_days` from when the change is accepted. Removing an action or goal cancels its training if it has not started. Each adjustment is kept in the plan's `history`. Only `active` or `draft` plans change (`409 PLAN_CLOSED`).
- **Reading plans (AI service):** `GET /api/ai/v1/development-plans?employee_id=&status=` (BE-050) gives `{ items, next_cursor }`, newest first; `GET /api/ai/v1/development-plans/:id` (BE-051) gives one plan. Each plan has `id, employee_id, status, owner_id, start_date, end_date, objectives, source, goals: [{ id, skill_id, skill_name, status, from_level, to_level, objective, due_date, progress_pct, milestones, actions: [{ id, type, title, catalogue_item_id, scenario_id, status, due_date }] }]`. An action's `status` is `not_started`, `in_progress` or `done` (from its training item when it has one); a goal's `progress_pct` is the share of actions done, or the employee's own progress if higher, and 100 once complete. Removed goals and actions are left out. Plans of employees the caller may not see answer `404`.

`GET /api/v1/development-plans/:employeeId` is unchanged: it is still the plan BCMS puts together from gaps, goals and training, and it now includes the AI plan's goals and training.

### AI Talent Assessment: `/api/v1/talent/assessments`

An approved assessment from the organisation's library (`/org-assessments`) given to employees to take, then scored by an assessor with the AI service's help. Needs the `talent_assessment` feature (`403 FEATURE_NOT_ENABLED` otherwise). The BE-xxx numbers are the AI service's names for these endpoints (`ai-service/src/cfp_ai/config/backend-endpoints.registry.yaml` in the frontend repo).

| Endpoint                                               | Who                                        | Body                                                                         | Response                                                                        |
| ------------------------------------------------------ | ------------------------------------------ | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `GET /talent/assessments?status=&employeeId=`          | `assessments.view` or `assessments.manage` |                                                                              | `{ assessments }`                                                               |
| `POST /talent/assessments`                             | `assessments.manage`                       | `{ orgAssessmentId, employeeIds, type?, dueAt?, title? }`                    | `201 { assessments, skipped: [{ employeeId, name, reason }] }`                  |
| `DELETE /talent/assessments/:id`                       | `assessments.manage`                       |                                                                              | `204`; `409 ALREADY_SUBMITTED`                                                  |
| `GET /me/assessments` (BE-072)                         | the signed-in employee                     |                                                                              | `{ assessments: [{ assessment_id, title, type, status, due_at, item_count }] }` |
| `GET /talent/assessments/:id/delivery` (BE-069)        | the employee it was given to               |                                                                              | `{ assessment }` with `items`, without the answer key                           |
| `POST /talent/assessments/:id/responses` (BE-073)      | the employee it was given to               | `{ responses: [{ item_id, selected_option_key, response_text?, rating? }] }` | `{ status: "submitted", submitted_at }`; `422 RESPONSES_INCOMPLETE`             |
| `PATCH /talent/assessments/:id/rubric/:rowId` (BE-063) | `assessments.manage`                       | `{ score, score_source, comment? }`                                          | `{ assessment }`; `409 NOT_SUBMITTED`                                           |
| `POST /talent/assessments/:id/reports` (BE-067)        | `assessments.manage`                       | `{ report, source }`                                                         | `201 { report: { id, created_at } }`                                            |

- Only an `approved` library assessment with questions can be given (`422 ASSESSMENT_NOT_APPROVED`, `ASSESSMENT_EMPTY`). `type` is `development` (default) or `promotion`; `dueAt` is `YYYY-MM-DD`; `title` defaults to the library assessment's name.
- The rubric is the employee's job role skills when it is given: only an agreed profile (`approved` or `published`), and only its approved skills with a required level. Employees who cannot take it are skipped with the reason: not a current employee, already has this assessment open, no job role, no agreed profile, or no approved skills with a level.
- Status: `assigned` → `in_progress` (the employee opens it) → `submitted` → `reviewed` (every rubric row scored). The employee sees `reviewed` as `submitted`.
- Every library question is answered by picking one option, so each item is a `situational_judgement` item and needs a `selected_option_key`. The employee submits all answers at once. Anyone else asking for an assessment gets `404`.
- Scores are 0–10 with `score_source` `human`, `ai_accepted` or `ai_overridden`. Confirmed scores stay on the talent assessment; they do not change the employee's capability levels.

The AI service reads them at `/api/ai/v1`, with an assessor's token (`assessments.view` or `assessments.manage`; anyone else gets `404`):

- `GET /talent/assessments/:id` (BE-060): `{ id, type, subject: { type: "employee", id }, role_id, role_profile_version, status, rubric_version, rubric: [{ row_id, skill_id, required_level, score, score_source }], library_item_ids, created_by, title, objectives }`. `skill_id` is the same `skillKey` as the role profile.
- `GET /talent/assessments/:id/responses` (BE-061): `{ items, next_cursor }`, empty until submitted.
- `GET /talent/assessments/:id/items` (BE-068): `{ items, next_cursor }`, the questions with the answer key: a correct option scores `5`, others `1`. A question's competency is matched to a rubric skill by name for its `skill_ids` and `target_level`.

### Manager Hub: `/api/v1/manager` and `/api/v1/me`

The team lead's dashboard. A manager's team is their direct reports: employees whose `managerId` is the signed-in user's employee record (`employees.user_id`). No access-role permission is needed; a manager only sees their own reports and an employee only themself. Accounts without an employee record get `404 NO_EMPLOYEE_RECORD`; super admins get 403. Every route here needs the organisation's `assessments` feature, otherwise `403 FEATURE_NOT_ENABLED`.

| Endpoint                                                             | Body                                                               | Response                                                                                        |
| -------------------------------------------------------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `GET /manager/team/overview?gapLimit=5`                              |                                                                    | `{ team, cards, actions, skillGaps, pendingVerification }` (`gapLimit=all` for every gap)       |
| `GET /manager/team`                                                  |                                                                    | `{ team, members }`, each with a capability `summary`                                           |
| `GET /manager/team/skill-gaps`                                       |                                                                    | `{ skillGaps }` ("Full gap analysis")                                                           |
| `GET /manager/team/export`                                           |                                                                    | CSV ("Export Team Report")                                                                      |
| `GET /manager/team/members/:employeeId/capabilities`                 |                                                                    | `{ member }` with `skills`                                                                      |
| `POST /manager/team/members/:employeeId/capabilities/verify`         | `{ decisions: [{ skillKey, verifiedLevel }] }`                     | `{ member }`; `422 UNKNOWN_SKILL`                                                               |
| `GET /manager/team/members/:employeeId/evidence`                     | `?status=unreviewed\|accepted\|needs_more`                         | `{ evidence }`: the report's own evidence, with files at `…/evidence/:evidenceId/files/:fileId` |
| `POST /manager/team/members/:employeeId/evidence/:evidenceId/review` | `{ status: accepted\|needs_more, note? }` (a note to ask for more) | `{ evidence }`; the report is notified                                                          |
| `GET /me/capabilities`                                               |                                                                    | `{ employee }` with `skills`                                                                    |
| `PUT /me/capabilities`                                               | `{ skills: [{ skillKey, level }] }`                                | `{ employee }` (self-assessment)                                                                |

- Skills come from the employee's job role profile. `skillKey` identifies a skill (`ref:<ai skill id>` or `name:<lower-case name>`) and is returned on every skill, including `GET /job-roles/:id`, so levels survive a profile being regenerated. Levels are 0-7.
- Each skill has `requiredLevel`, `selfAssessedLevel`, `verifiedLevel`, `gap` (required minus verified, never below 0) and `status`: `verified`, `pending_verification` (self-assessed since the last verification) or `not_assessed`. Managers can verify a skill that was never self-assessed.
- Average capability score: for each employee, the average of verified ÷ required level (capped at 100%) over their verified skills; the card averages those employees (`employeesWithResults`).
- Pending verification: employees with at least one skill waiting for the manager. Complete assessments: employees with at least one skill neither verified nor waiting.
- Skill gaps: per skill, the average gap among employees who fall short, how many fall short (`employeesAffected`) of how many were verified (`employeesAssessed`). Priority: 2+ levels `critical`, 1+ `moderate`, else `minor`.
- Skills improved (`cards.skillsImproved`): skills whose verified level rose between each report's last two released capability assessments, `{ value, employeesCompared, items: [{ employeeId, fullName, skillKey, name, from, to }], available }`. Only skills the reviewer verified both times count. Reports with fewer than two released assessments are not compared; `value` is `null` when nobody was.
- Review development plans and Follow up on learning (the `review_development_plans` and `follow_up_learning` actions) need the `ld_library` feature, otherwise `available: false` and `pending: null`. Plans: the reports' active development plans with a goal past its due date, or past the plan's end date. Learning: the reports' training that is assigned or in progress and past its due date. Both add `employeeIds`, the reports concerned.

`npm run seed:team` (after `seed:org-admin`) gives the seeded admin an employee record and three direct reports in IT Infrastructure: one verified with gaps, one awaiting verification and one not assessed. Running it again resets them.

### Employees: `/api/v1/employees` and `/api/v1/employee-changes`

Permissions: `employees.view`, `employees.manage`, `employees.approve`. A job role brings its department; a new job role starts the mapping as `pending` and `aligned` confirms it. Managers must be current employees, with no loops. Removing keeps the record and needs the person's direct reports moved first. Employee IDs are unique ignoring case. An account with the same email is linked automatically. Import (`POST /employees/import`, up to 2,000 rows) adds every row or none; `dryRun` only checks.

With approvals on (`PUT /employee-changes/settings { enabled }`, Organisation Admins, off by default), new employees, imports, job role / department / mapping changes and removals answer `409 APPROVAL_REQUIRED` and go through `POST /employee-changes { kind, employeeId?, data }` instead. Someone other than the submitter approves; one pending change per employee.

### Skills profile review: `/api/v1/job-roles/:id/skills` and `/profile/*`

Draft → `submit` (every skill accepted, with a level 1–7) → `approve` publishes it, or `request-changes { note }`. Submitted and published profiles are locked (`409 PROFILE_LOCKED`); `reopen` makes them a draft. Approving needs `profiles.approve`. `GET /job-roles/levels` lists the scale.

### Capability assessments: `/api/v1/assessment-cycles` and `/api/v1/assessments`

Stages 1 to 3 of the capability assessment spec: cycles, self-assessment, evidence, reviewer decisions, calibration and release, deadline extensions, reviewer changes, reasonable adjustments, and second reviews (`/disagreements`). The AI interview (stage 4) is not built yet. Releasing copies self-ratings and levels into the employees' capability records, which the Manager Hub reads. Every route needs the `assessments` feature; running cycles needs `assessments.manage`, and `assessments.view` sees every assessment. Otherwise people see their own assessment and the ones they review; anything else is `404`.

Activating a cycle creates one assessment per current employee in scope whose mapping is confirmed, whose job role profile is approved or published with approved skills, who isn't in another active cycle and whose line manager has an active account (the reviewer). The rest are listed in `excluded` with the reason. Until results are released, the employee sees only "more evidence" requests. Evidence files are stored in Postgres (10 MB each).

### Growth, settings, skills library and notifications

| Endpoint                                                                                                          | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET/POST /me/goals`, `GET/PATCH /me/goals/:id`                                                                   | The signed-in employee's goals (optionally for a skill from their profile or the library), with progress 0-100, status `active`/`completed`/`cancelled`, and the current levels for the goal's skill. 422 `NO_EMPLOYEE_RECORD` for accounts without an employee record.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `GET/POST /me/evidence`, `GET /me/evidence/:id/files/:fileId`                                                     | Personal evidence (multipart, like assessment evidence), linked to a goal or a skill. Each item shows its line manager's `review` (`{ status: accepted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | needs_more, note, reviewer, at }`, or null). |
| `GET /me/timeline`                                                                                                | Verified skill levels, completed goals, evidence, submitted and released assessments, newest first.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `GET/PUT /org/settings`, `PUT/DELETE /org/settings/logo`                                                          | Org admin. Legal name, admin email, colours, logo (PNG/JPEG/SVG/WebP, 2 MB), and two rules: `profileVerification` (`approval_required` or `auto_publish`, where submitting publishes) and `skillAddition` (`library_or_custom` or `library_only`). Also `industry` (free text) and `country` (ISO 3166 code like `NG`, returned with `countryName`), both shown on `GET /org/overview` under `organisation`. The logo is served publicly at `/tenants/:slug/logo`, and `GET /tenants/:slug` returns `branding`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `GET/POST /skills`, `GET/PATCH /skills/:id`                                                                       | The skills library. Read by anyone in the organisation; changes need `structure.manage`. Each skill has its `skillKey`, how many job role profiles use it (`jobRoleCount`), how many current employees hold one of those roles (`employeeCount`) and the range of levels those profiles require (`requiredLevels: { min, max }`, or `null` when none sets one). `levels` is what each level looks like for this skill, `[{ level, label, description, indicators }]` (levels 1-7, each once, `description` required, up to 10 indicators). Sending `levels` replaces them all; levels a skill doesn't describe use the level framework. `status` is `draft`, `published` or `retired` (a new skill is `draft` or `published`, by default `published`); only a published skill is active, so drafts and retired skills aren't offered for profiles or records. `GET /skills?status=` lists one status. A change sending only `isActive` (older clients) makes the skill `published` (true) or `draft` (false). Skills that were inactive before statuses existed became drafts. |
| `GET /skills/duplicates`                                                                                          | Pairs of draft or published skills that may be the same skill under two names: `{ pairs: [{ skills: [{ id, name, status }, …], reason, score }] }`, strongest first, at most 50. `reason` is `same_code` (same `ref`), `same_words` (same words ignoring order, case, punctuation, "&"/"and" and plurals), `similar_spelling` or `contained` (the shorter name's words all appear in the longer one, which adds at most two). Suggestions only: nothing is merged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `GET/PUT /skills/framework`                                                                                       | Names and descriptions for levels 1-7 (SFIA defaults until changed). `/job-roles/levels` returns the organisation's framework.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `GET /notifications`, `POST /notifications/:id/read`, `POST /notifications/read-all`, `DELETE /notifications/:id` | In-app notifications (`DELETE` dismisses one of your own), created when an assessment opens, is submitted, needs more evidence, is released, changes reviewer or deadline, on adjustments and second reviews, and when an employee change is approved or rejected.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `POST /org/import`                                                                                                | Departments and job roles in bulk, with `dryRun`. Existing ones are left as they are; nothing is imported if any row has a problem.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `GET /job-roles/:id/profile/versions`, `POST …/versions/:versionId/restore`                                       | A snapshot is kept each time a profile is published. Restoring puts that version's overview, job description and skills back as a draft.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

### Departments and sub-departments

Departments can be nested up to 5 levels (e.g. Technology → IT Infrastructure → Networks). Give `parentId` when creating or updating a department (`null` moves it to the top level). A department cannot go under itself or one of its own sub-departments (`DEPARTMENT_LOOP`), a move that would go past 5 levels is refused (`TOO_DEEP`), and a department with sub-departments cannot be deleted (`HAS_SUB_DEPARTMENTS`).

- `GET /org/departments` returns each department's `parent`, `level`, `path`, `childCount` and `withSubDepartments` totals, parents first. `?view=tree` nests `children`; `?parentId=root` (or an id) lists one level.
- `GET /org/departments/:id` adds `ancestors` (breadcrumb) and `children`.
- Filtering by `departmentId` includes its sub-departments: employees, job roles, development plans, vacancies, insights, and department-scoped assessment cycles. Insights department figures roll up their sub-departments.
- `POST /org/import`: department rows take an optional `parent` (name of an existing department or one in the file). The CSV export has `parent` and `path` columns.

### Learning, insights and platform support

| Endpoint                                                                    | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET/POST /learning/resources`, `GET/PATCH /learning/resources/:id`         | The L&D library (needs the `ld_library` feature). Anyone can read; changes need `learning.manage`. Resources link to skills by `skillKey`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `GET/POST /training-plan`, `PATCH /training-plan/:id`                       | Training allocated to employees by their line manager or a `learning.manage` holder; employees can enrol themselves in a library resource. Employees move their own to `in_progress`/`completed`; managers can also change the due date or cancel. Assigning and completing send notifications.                                                                                                                                                                                                                                                                                                               |
| `GET /development-plans`, `GET /development-plans/:employeeId`              | Put together on request: skill gaps (largest first), goals, training and library resources for the gaps. Everyone sees their own; line managers their reports; `employees.view` or `learning.manage` everyone.                                                                                                                                                                                                                                                                                                                                                                                                |
| `GET /insights/overview`, `/insights/gaps`, `/insights/learning`            | `reports.view` and the `reports` feature. Filter with `departmentId`, `from`, `to` (default the last 12 months). Capability score, coverage, assessment completion, a monthly trend, health by department; largest gaps and level distributions; training completion and verified levels for trained vs untrained skills.                                                                                                                                                                                                                                                                                     |
| `GET /insights/cycles?departmentId=&limit=3`                                | Same access. The latest `limit` completed cycles with released results, oldest first: people and capability score overall and per department (from the levels and required levels recorded on each assessment, so later profile changes don't alter them; `null` without verified skills). `requirementsChanged`/`changedRequirements` flag a cycle where people's required levels differ from their previous assessment. `improvements`: people with released assessments in two cycles (`compared`), gaps closed between their latest two, and up to 20 skills whose verified level went up, largest first. |
| `GET /platform/audit`                                                       | Super admin. Every change made through the API, every sign-in attempt, and everything a support session does. Filters, paging, and `format=csv` for an export (up to 10,000 rows). Request bodies are not stored.                                                                                                                                                                                                                                                                                                                                                                                             |
| `GET/POST /platform/support/tickets`, `PATCH /platform/support/tickets/:id` | Super admin support tickets per organisation (`SUP-10001`…).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `GET/POST /platform/support/sessions`, `POST …/:id/end`                     | Temporary access to a tenant (15-240 minutes, `read_only` by default, or `full`). Returns an access token that acts as the tenant's organisation admin; a read-only token can't change anything. The tenant's admins are notified, and ending or expiring the session stops the token.                                                                                                                                                                                                                                                                                                                        |

### Recruitment (Talent Assessment feature)

Permissions: `recruitment.view` (see everything), `recruitment.manage` (create and move candidates on), `recruitment.approve` (approve vacancies and assessments; not your own submission unless you are an organisation admin). A vacancy's hiring manager sees its applications and can add notes without any of these.

| Endpoint                                                                                                                                                                               | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/org-assessments`                                                                                                                                                                     | The organisation's recruitment assessment library. `GET /templates` lists published master templates and `GET /templates/:id` shows one with its questions, answer keys and marking guides (to preview before copying; drafts and archived ones are not found); `POST` with `templateId` copies one with its questions. Each question has an `origin` (null when written by a person here): `POST /:id/questions` may send `{ kind: "ai", model, promptVersion, generatedAt, draftId, source }` for an AI draft, and copies from a master get `{ kind: "template", source: "<template> Q01" }`. Editing keeps it, and approved versions keep it. Questions as for master templates. Workflow: draft/returned → `submit` → `approve` or `return` {note} → `retire`; the submitter can `withdraw` it back to draft before a decision; approvers can review each question with `POST /:id/questions/:questionId/review` `{ decision: approved                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | returned | rejected, comment }`(comment needed to return or reject; shown as`review`on each question and summed in the assessment's`review`), editing a question clears its decision, and an assessment with a returned or rejected question can't be approved (`409 QUESTIONS_NOT_APPROVED`); `jobRoleIds`links the roles it is for (returned as`jobRoles: [{ id, title }]`, filter the list with `?jobRoleId=`; can change any time before it is retired); `copy`makes a new draft;`revise`takes an approved assessment back to draft to change it.`POST /:id/discard-revision`drops a revision in draft or returned: the assessment goes back to its latest approved version's settings and questions (same ids; linked roles stay), with`409 NOT_A_REVISION`, or `409 IN_REVIEW` until it is withdrawn. Each approval saves a numbered version (`version`on the assessment;`GET /:id/versions`, `GET /:id/versions/:version` with its questions and answer key). While a revision is in progress the latest approved version stays in use (`revising: true`), candidates and employees are shown and scored against the version they were given, and outcomes use that version's pass mark. Drafts with approved versions can't be deleted; retire them instead. Only approved assessments can be used. |
| `/vacancies`                                                                                                                                                                           | Draft → `submit` → `approve`/`return` → `publish` ⇄ `pause` → `close` (`{ reason? }`, kept as `closeReason`). Once approved only `closingDate`, `openings` and `hiringManagerUserId` change. Each vacancy has its pipeline counts and public URL. `consentText` is the wording candidates agree to when applying (`{organisation}` is filled in; null uses `defaultConsentText`); each application keeps the exact wording as `consentText`. `interview: { enabled, passMark, questionSetId }` sets up the AI-avatar interview stage (an approved assessment's questions; required before submitting when enabled) and `camera` (`off`, `optional`, `required`) says whether candidates keep their camera on; the public vacancy, assessment and interview pages show `camera`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `/applications`                                                                                                                                                                        | List, detail (notes, assessment results, interview answers), `/cv`, `PUT`/`DELETE /cv-issue` (`{ note }`: HR's flag that the CV's text could not be read; shown as `cvIssue`), `/notes`, `/stage` (new → screening → assessment → interview → offer), `/decision` (hired or rejected; emails the candidate and expires open links), `/assessment-invite` (`409 ALREADY_INVITED` with `details.candidateAssessmentId` while a link is open), `/assessments/:assessmentId/resend` (a new link to an unsubmitted assessment; earlier links stop working; `409 ALREADY_SUBMITTED` after submission), `/assessments/:assessmentId/extra-time` (`{ minutes, reason }`, before or during the attempt, at most 120 minutes in total; the candidate's `endsAt` and the `late` flag count it; listed in `assessments[].extraTime`), `/assessments/:assessmentId/camera-waiver` (`{ reason }`: lets the candidate continue without a required camera; once, before submission). Each assessment also has `events` (from the invitation on) and `camera` (`policy`, `agreedAt`, `waived`, `on`, `events`), `/interview-invite` (1-10 written questions), `PUT /interviews/:interviewId/answers/:questionId` (`{ score: 0-5, comment? }` on a submitted interview; `interviews[].score` (0-100, unanswered questions score 0) and `passed` (against the vacancy's interview pass mark) wait until every answer is marked; `awaitingMarking` counts what is left), `/interviews/:interviewId/camera-waiver` (`{ reason }`: lets the candidate answer without the camera the vacancy requires; `422 CAMERA_NOT_REQUIRED`, `409 ALREADY_SUBMITTED`, `409 ALREADY_WAIVED`). Each interview lists its `events` and `camera` log as assessments do. Invites email a personal link and also return it. |
| `/public/careers/:slug`, `…/vacancies/:id`, `…/apply`                                                                                                                                  | No sign-in. Open vacancies and applying (multipart, CV as PDF or Word up to 5 MB, `consent=true`, optional `keepOnFile`). 10 applications a minute per IP.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `/public/assessments/:token` (`GET`, `/start`, `/submit`, `/events`, `/camera`), `/public/interviews/:token` (`GET`, `/submit`, `/events`, `/camera`), `POST /public/cv-bank/withdraw` | The links in candidate emails. Tokens are stored hashed; correct answers never reach the candidate; the timer starts at `/start` (late submissions are accepted and marked late). `/events` (`opened`, `autosaved`, `support_requested`, `time_expired`) and `/camera` (`agreed`, `on`, `off`, `alternative_requested`; `422 CAMERA_OFF` when the vacancy has no camera) take `{ type, note? }` from the candidate's page, up to 500 an attempt; BCMS records started, resumed, resent, extra time and submitted itself. The interview link takes `/events` (`opened`, `technical_issue`, `reschedule_requested`, `consent_declined`: asked for another way to take part) and the same `/camera` events, until it is sent or expires; requests (a problem, a reschedule, another way to take part, an alternative to the camera) also notify the hiring manager and the vacancy's creator (`candidate_interview_request`, with the message as `body`). `GET` gives the vacancy's `camera` and `cameraWaived`. Times and short notes only, never images, and never scored.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `/cv-bank`                                                                                                                                                                             | Candidates kept on file: from applications (`keepOnFile`) or added by a recruiter who confirms consent (`consentConfirmed=true`, `consentMonths` 1-24). `/invite` emails a link to an open vacancy. Every email has a "remove my details" link. Entries are deleted automatically when consent runs out (checked hourly; default `CV_BANK_MONTHS=12`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

**Hiring Manager decisions.** Only the vacancy's hiring manager makes them (`403 NOT_HIRING_MANAGER` for anyone else, HR included; HR keeps `/decision`). Every decision is kept, with who and when.

- Each application has an `outcome`: `qualified`, `not_progressed`, `human_review` or `pending` (still going through the stages). Hired is `qualified`; rejected and withdrawn are `not_progressed`. Otherwise a referral no later override has settled makes it `human_review`, then the latest override decides it, then the assessment score against the pass mark (no pass mark: `qualified`). Without a score, `interview` or `offer` is `qualified`.
- `POST /applications/:id/refer { reason }` (`recruitment.manage`, reason of at least 10 characters): HR sends a candidate whose outcome is `not_progressed` (below the pass mark) to the hiring manager for human review, who is notified. `409 NOT_BELOW_PASS_MARK` for any other outcome, `409 ALREADY_REFERRED`, `422 NO_HIRING_MANAGER`. The outcome stays `human_review` until the hiring manager overrides it (to `qualified` or `not_progressed`) or decides `not_progressed`; selecting needs an override to `qualified` first. Applications carry `referral: { reason, by: { id, name }, at }` or `null`.
- `POST /applications/:id/hiring-decision { decision, note, notifyCandidate? }`: `selected` (for a physical interview), `hold` or `not_progressed`. `hold` and `not_progressed` need a `note`. Selecting needs a `qualified` outcome (`409 NOT_QUALIFIED`: override first). `not_progressed` rejects the application and expires its open links. The candidate is emailed for `selected` and `not_progressed` unless `notifyCandidate` is `false`; the vacancy's creator gets a notification.
- `POST /applications/:id/hiring-override { to, reason }`: changes the outcome to `qualified` or `not_progressed`, with a reason of at least 15 characters (`409 SAME_OUTCOME` if unchanged). It changes what the hiring manager may decide next, not the application's status.
- Both need an open application (`409 APPLICATION_CLOSED`) whose outcome is not `pending` (`409 NOT_READY`), and answer `{ application }`.
- Applications in the list carry `outcome` and `hiringDecision` (the latest, or `null`); one application also has `hiringDecisions`, oldest first: `{ id, decision, note, override: { from, to } | null, by: { id, name }, at }`.

**Saved CV analyses and fit checks.** The AI service analyses a CV against a role; BCMS keeps the result as it came (an object, up to 200 KB) with the role title, who ran it and when. A screening signal, not a score.

- `PUT /applications/:id/cv-analysis { result, roleTitle }`: anyone who can see the application, hiring managers included. Keeps the latest. Applications in the list and the detail carry `cvAnalysis: { result, roleTitle, analysedAt, analysedBy: { id, name } }` or `null`.
- `PUT /cv-bank/:id/fit-checks/:vacancyId { result, roleTitle }`: `recruitment.manage`, for a vacancy of the organisation (`404` otherwise). Keeps the latest per vacancy. CV bank entries carry `fitChecks: [{ vacancy: { id, title }, result, roleTitle, analysedAt, analysedBy }]`, newest first; a vacancy's are deleted with it.

**Candidate email log.** Every email BCMS sends a candidate is logged: who it went to, the subject, the kind (`application_received`, `assessment_invite`, `interview_invite`, `decision`, `hiring_decision`, `cv_bank_added`, `cv_bank_invite`), whether it was `sent` or `failed`, and when. The body is not kept, because its links are personal. Entries go when their application, vacancy or CV bank entry is deleted.

- `GET /applications/:id/emails`, `GET /vacancies/:id/emails` and `GET /cv-bank/:id/emails` answer `{ emails: [{ id, to, subject, kind, status, sentAt, applicationId }] }`, newest first (up to 500), to anyone who can see that record.

### Video avatar: `/api/v1/avatar`

`POST /avatar/sessions { purpose: "coach", coach?: "female" | "male" }` checks the `ai_coaching` feature and the person's monthly minutes (`AVATAR_MONTHLY_MINUTES`), then returns a short-lived token from the provider in `AVATAR_PROVIDER`, with `provider` saying which one:

- `heygen` (default): HeyGen LiveAvatar. `503` until `LIVEAVATAR_API_KEY` and `LIVEAVATAR_AVATAR_ID` are set.
- `simli`: Simli. `503` until `SIMLI_API_KEY` and a face are set. With both `SIMLI_FACE_ID_FEMALE` and `SIMLI_FACE_ID_MALE`, the face follows `coach`; otherwise `SIMLI_FACE_ID` is used. `SIMLI_BACKGROUND_ID` (the id Simli gave a background uploaded with `POST /assets/backgrounds`) is shown behind the face instead of its photo's own; Trinity-2 faces only, others ignore it. Unset, the photo's background stays. Warnings Simli returns, such as a background id that isn't the account's, are logged.

Every session is recorded in `avatar_sessions` with its provider. `POST /avatar/sessions/:id/end` (the person who started it, `200 { sessionId, endedAt, minutes }`) records when the video stopped, by the server's clock; ending it again changes nothing. An ended session counts the minutes it ran, rounded up (at least 1, at most its length); one never ended counts its full length. `GET /avatar/usage` answers `{ month, usedMinutes, allowanceMinutes, remainingMinutes }` on that basis. Interview sessions wait for capability assessments.

A Postman collection for these is in `docs/postman/`.

### Super admin: master assessment templates `/api/v1/assessment-templates`

Platform-wide templates every organisation can build assessments from. Super admin only.

| Method             | Path                                            | Notes                                                                                            |
| ------------------ | ----------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| GET                | `/options`                                      | Dropdown values (`{ value, label }`) for type, role family and proficiency                       |
| GET                | `/?search=&status=&assessmentType=&roleFamily=` | `{ templates, summary }`                                                                         |
| GET                | `/:id`                                          | `{ template }`                                                                                   |
| POST               | `/`                                             | Creates a draft. `competencies` may be a comma-separated string or an array                      |
| PATCH              | `/:id`                                          | Any field; `409 TEMPLATE_ARCHIVED` when archived                                                 |
| POST               | `/:id/publish`, `/:id/archive`, `/:id/restore`  | Draft to published (needs a competency), to archived, back to draft                              |
| DELETE             | `/:id`                                          | Drafts only (`409 TEMPLATE_NOT_DRAFT`)                                                           |
| GET                | `/:id/questions`                                | `{ questions, nextCode }`, in order, codes Q01, Q02 ...                                          |
| POST               | `/:id/questions`                                | `{ title, text, responseType, competency, difficulty, rubric?, options: [{ text, isCorrect }] }` |
| GET, PATCH, DELETE | `/:id/questions/:questionId`                    | Sent `options` replace all existing ones                                                         |
| PUT                | `/:id/questions/order`                          | `{ questionIds }`, every question once                                                           |

Publishing needs at least one competency and one question. Options: 2 to 10, none blank or repeated, exactly one correct (true / false: exactly 2); the correct one is labelled `(correct) ...`. `WRITTEN` questions have no options and need a marking guide in `rubric` (at least 10 characters); changing a question to written removes its options. Candidates' written answers are marked by a person: `PUT /applications/:id/assessments/:assessmentId/written/:questionId` `{ score: 0-5, comment? }`, and the assessment's score stays null until every answered written question is marked (each question counts the same; unanswered ones score 0). The application detail lists each assessment's `written` answers and `awaitingMarking`. Employees see written questions as `scenario` items with no options. A question's competency must be one of the template's. Names are unique ignoring case (`409 TEMPLATE_NAME_TAKEN`). Dropdown values live in `src/lib/assessmentOptions.js`; adding one needs no migration.

## Scripts

| Script                            | What it does                                                    |
| --------------------------------- | --------------------------------------------------------------- |
| `npm run dev`                     | Start with nodemon                                              |
| `npm start`                       | Start without auto-restart                                      |
| `npm test` / `npm run test:watch` | Run the Vitest + Supertest suite (uses DATABASE_URL)            |
| `npm run lint` / `npm run format` | ESLint / Prettier                                               |
| `npm run db:migrate`              | Create and apply a new migration after editing schema           |
| `npm run db:deploy`               | Apply existing migrations (CI / production)                     |
| `npm run db:studio`               | Open Prisma Studio                                              |
| `npm run user:create-super-admin` | Create or reset the platform super admin                        |
| `npm run seed:org-admin`          | Seed Demo Corp with a fully registered org admin (dev)          |
| `npm run seed:team`               | Seed a sample team (3 direct reports) for the Manager Hub (dev) |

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

| Variable         | Value                                                                                                                                  |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`   | `${{Postgres.DATABASE_URL}}` (reference to the Postgres service)                                                                       |
| `JWT_SECRET`     | A new random value, 32+ characters (not the one in your local `.env`)                                                                  |
| `NODE_ENV`       | `production`                                                                                                                           |
| `SMTP_URL`       | Your SMTP server, e.g. `smtps://user:password@smtp.example.com:465` (URL-encode special characters in the password, e.g. `@` as `%40`) |
| `APP_URL`        | The web app's public URL (invite links point here)                                                                                     |
| `MAIL_FROM`      | Optional; defaults to `BICMAS <no-reply@bicmasinstitute.com>`                                                                          |
| `JWT_EXPIRES_IN` | Optional; defaults to `1h`                                                                                                             |
| `AI_SIGNING_KEY` | Optional; the EC P-256 key for tokens issued to the AI service (see "Signing keys (BE-001)"). Generate it locally, paste it only here  |

Railway only allows outbound SMTP on its Pro plan; on lower plans connections to SMTP ports time out and every email fails (`"inviteSent": false`). After setting `SMTP_URL`, run `npm run mail:test -- you@example.com` in the Railway service shell (or `railway run npm run mail:test -- you@example.com`) to confirm delivery.

Railway sets `PORT` itself. In production the app refuses to start without `DATABASE_URL`, `JWT_SECRET` and `SMTP_URL`, and the error lists what is missing.

## Notes

- Prisma 7 uses the `prisma-client-js` generator (plain JavaScript output) and the `@prisma/adapter-pg` driver adapter.
- **Database URL:** locally, use Railway's public URL (`DATABASE_PUBLIC_URL`, host `*.proxy.rlwy.net`). When the API is deployed on Railway, set `DATABASE_URL` to `${{Postgres.DATABASE_URL}}` (the private `postgres.railway.internal` host only resolves inside Railway).
- **pgvector:** the `0_init` migration runs `CREATE EXTENSION vector`. Railway's standard Postgres image may not include pgvector; if the migration fails, deploy Railway's pgvector Postgres template instead.
- **CORS:** every origin is allowed (`Access-Control-Allow-Origin: *`). Cookies are not allowed with a wildcard origin, so clients should send auth tokens in the `Authorization` header.
