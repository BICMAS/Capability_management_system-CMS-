# BICMAS API: curl examples

Every endpoint, ready to paste into Git Bash (or any bash shell). Replace the `<...>` values with your own.

## 0. Setup

```bash
BASE=http://localhost:4000/api/v1
```

After logging in (step 2), copy `accessToken` from the response:

```bash
TOKEN=<paste accessToken here>
```

IDs used below come from earlier responses:

```bash
ORG_ID=<organisation id>
ORG_ADMIN_ID=<organisation admin user id>
ROLE_ID=<role id>
USER_ID=<user id>
```

Add `-i` to any command to also see the status code and headers (for example `x-request-id` and the rate-limit headers).

---

## 1. Health (public)

```bash
curl -s $BASE/health
```

```bash
curl -s $BASE/health/ready
```

## 2. Auth

**Log in** (super admin or organisation user). Returns `accessToken`:

```bash
curl -s -X POST $BASE/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"you@company.com","password":"<your password>"}'
```

**Current user:**

```bash
curl -s $BASE/auth/me -H "Authorization: Bearer $TOKEN"
```

**Set password from an invite link** (the `token` is the `?token=` value in the invite email; locally, the email is printed in the server log):

```bash
curl -s -X POST $BASE/auth/set-password \
  -H "Content-Type: application/json" \
  -d '{"token":"<token from invite link>","password":"<new password, 12+ characters>"}'
```

## 3. Tenant lookup (public, no login)

Does a tenant slug exist? For the login page at `<slug>.bicmas.com`. Returns `200 { tenant: { slug, name, status } }`, or `404 TENANT_NOT_FOUND` for unknown slugs and drafts.

```bash
curl -s $BASE/tenants/acme
```

## 4. Organisations (super admin token)

**Form helpers:**

```bash
curl -s $BASE/organisations/subscription-tiers -H "Authorization: Bearer $TOKEN"
```

```bash
curl -s $BASE/organisations/features -H "Authorization: Bearer $TOKEN"
```

**Is a slug free to use?** (for the setup form; returns `available`, plus `reason`: `taken`, `reserved` or `invalid`):

```bash
curl -s "$BASE/organisations/slug-availability?slug=acme" -H "Authorization: Bearer $TOKEN"
```

**Provision Resources (new form).** Creates the organisation and emails the admin an invite. `features` is optional; leave it out to use the tier's defaults:

```bash
curl -s -X POST $BASE/organisations \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{
    "name": "Acme Corp",
    "slug": "acme",
    "subscriptionTier": "STANDARD",
    "features": ["ld_library", "assessments", "reports", "ai_coaching"],
    "admin": { "name": "Ada Admin", "email": "ada@acme.com" }
  }'
```

**Save Draft (new form).** Only `name` is required:

```bash
curl -s -X POST $BASE/organisations/drafts \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"Globex Ltd","slug":"globex","subscriptionTier":"PILOT_TRIAL","admin":{"name":"Gary Globex"}}'
```

**Save Draft again (edit a draft).** `""` or `null` clears a field. Changing the tier without `features` resets features to that tier's defaults:

```bash
curl -s -X PATCH $BASE/organisations/$ORG_ID \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"subscriptionTier":"ENTERPRISE_PLUS","admin":{"email":"gary@globex.com"}}'
```

**Provision Resources (saved draft).** Returns `400 DRAFT_INCOMPLETE` with the missing fields if the draft is not complete:

```bash
curl -s -X POST $BASE/organisations/$ORG_ID/provision -H "Authorization: Bearer $TOKEN"
```

**List** (optionally filter by `status=draft|active|suspended`):

```bash
curl -s $BASE/organisations -H "Authorization: Bearer $TOKEN"
```

```bash
curl -s "$BASE/organisations?status=draft" -H "Authorization: Bearer $TOKEN"
```

**Get one** (includes its admins):

```bash
curl -s $BASE/organisations/$ORG_ID -H "Authorization: Bearer $TOKEN"
```

**Update an active organisation** (name, tier, features):

```bash
curl -s -X PATCH $BASE/organisations/$ORG_ID \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"Acme Corporation","features":["ld_library","assessments","reports","multi_bu"]}'
```

**Suspend / reactivate** (suspending blocks every sign-in in that organisation):

```bash
curl -s -X PATCH $BASE/organisations/$ORG_ID \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"isActive":false}'
```

```bash
curl -s -X PATCH $BASE/organisations/$ORG_ID \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"isActive":true}'
```

**Resend the admin's invite** (only while they have not set a password):

```bash
curl -s -X POST $BASE/organisations/$ORG_ID/admins/$ORG_ADMIN_ID/resend-invite -H "Authorization: Bearer $TOKEN"
```

**Delete a draft** (`204`; provisioned organisations return `409 NOT_A_DRAFT`):

```bash
curl -s -i -X DELETE $BASE/organisations/$ORG_ID -H "Authorization: Bearer $TOKEN"
```

## 5. Roles (organisation user token with `roles.view` / `roles.manage`)

Log in as the organisation admin first (after they set their password), and use their token as `TOKEN`.

**Permission checklist for the role form:**

```bash
curl -s $BASE/roles/permissions -H "Authorization: Bearer $TOKEN"
```

**List / get:**

```bash
curl -s $BASE/roles -H "Authorization: Bearer $TOKEN"
```

```bash
curl -s $BASE/roles/$ROLE_ID -H "Authorization: Bearer $TOKEN"
```

**Create:**

```bash
curl -s -X POST $BASE/roles \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"HR & L&D","description":"Manages people and roles","permissions":["users.view","users.manage","roles.view"]}'
```

**Update:**

```bash
curl -s -X PATCH $BASE/roles/$ROLE_ID \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"permissions":["users.view","roles.view"]}'
```

**Delete** (not allowed for the admin role or a role still assigned to users):

```bash
curl -s -i -X DELETE $BASE/roles/$ROLE_ID -H "Authorization: Bearer $TOKEN"
```

## 6. Users (organisation user token with `users.view` / `users.manage`)

**List / get:**

```bash
curl -s $BASE/users -H "Authorization: Bearer $TOKEN"
```

```bash
curl -s $BASE/users/$USER_ID -H "Authorization: Bearer $TOKEN"
```

**Invite** (emails a set-password link):

```bash
curl -s -X POST $BASE/users \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d "{\"email\":\"eli@acme.com\",\"firstName\":\"Eli\",\"lastName\":\"Employee\",\"roleId\":\"$ROLE_ID\"}"
```

**Update** (name, role, or deactivate):

```bash
curl -s -X PATCH $BASE/users/$USER_ID \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"isActive":false}'
```

**Resend invite:**

```bash
curl -s -X POST $BASE/users/$USER_ID/resend-invite -H "Authorization: Bearer $TOKEN"
```

---

## Typical end-to-end run

1. Log in as the super admin and set `TOKEN`.
2. Check the slug, then provision an organisation. Note `organisation.id` and `admin.id`.
3. Find the admin's set-password link in the server log (no SMTP locally) and call `/auth/set-password`.
4. Log in as that admin, set `TOKEN` again, then create roles and invite users.
5. `curl $BASE/tenants/<slug>` now returns the tenant.
