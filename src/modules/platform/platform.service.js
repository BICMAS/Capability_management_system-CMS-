import { prisma } from '../../lib/prisma.js';
import { SUBSCRIPTION_TIERS } from '../../lib/subscriptionTiers.js';
import { flushUsage, hourStart } from '../../lib/usageMeter.js';
import { initials } from '../../lib/tenantReference.js';
import { ORGANISATION_STATUSES, adminSetupSelect, statusOf } from '../../lib/organisationStatus.js';

export { initials };

const DAY_MS = 24 * 60 * 60 * 1000;

/** First day (UTC) of each of the last `count` months, oldest first, ending with the current month. */
export function lastMonths(count, now = new Date()) {
  const months = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    months.push(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)));
  }
  return months;
}

const monthKey = (d) => d.toISOString().slice(0, 7); // "2026-07"
const monthLabel = (d) => d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' }); // "Jul"

async function activeTenantStats(now) {
  const active = { status: 'ACTIVE', isActive: true };
  const [total, addedThisWeek] = await Promise.all([
    prisma.organisation.count({ where: active }),
    prisma.organisation.count({
      where: { ...active, provisionedAt: { gte: new Date(now.getTime() - 7 * DAY_MS) } },
    }),
  ]);
  return { total, addedThisWeek };
}

async function globalUserBase() {
  // Every active user in a provisioned organisation. Super admins have no organisation.
  const total = await prisma.user.count({
    where: { isActive: true, isSuperAdmin: false, organisation: { status: 'ACTIVE' } },
  });
  return { total };
}

async function activityTrend(monthCount, now) {
  const months = lastMonths(monthCount, now);
  const rows = await prisma.$queryRaw`
    SELECT to_char(date_trunc('month', period_start AT TIME ZONE 'UTC'), 'YYYY-MM') AS month,
           SUM(request_count)::bigint AS requests
    FROM tenant_usage_hourly
    WHERE period_start >= ${months[0]}
    GROUP BY 1`;
  const byMonth = new Map(rows.map((r) => [r.month, Number(r.requests)]));
  return months.map((d) => ({
    month: monthKey(d),
    label: monthLabel(d),
    requests: byMonth.get(monthKey(d)) ?? 0,
  }));
}

async function topTenants(limit, now) {
  // The last 24 whole-or-partial hour buckets, i.e. the rolling last 24 hours.
  const since = hourStart(new Date(now.getTime() - DAY_MS + 60 * 60 * 1000));
  const [usage, organisations] = await Promise.all([
    prisma.tenantUsage.groupBy({
      by: ['organisationId'],
      where: { periodStart: { gte: since } },
      _sum: { requestCount: true },
    }),
    prisma.organisation.findMany({
      where: { status: 'ACTIVE' },
      select: {
        id: true,
        reference: true,
        name: true,
        slug: true,
        subscriptionTier: true,
        status: true,
        isActive: true,
        ...adminSetupSelect,
        _count: { select: { users: { where: { isActive: true } } } },
      },
    }),
  ]);

  const requests = new Map(usage.map((u) => [u.organisationId, u._sum.requestCount ?? 0]));
  return organisations
    .map((o) => ({
      id: o.id,
      reference: o.reference,
      name: o.name,
      slug: o.slug,
      initials: initials(o.name),
      userCount: o._count.users,
      apiRequests24h: requests.get(o.id) ?? 0,
      subscriptionTier: o.subscriptionTier,
      subscriptionTierLabel: o.subscriptionTier ? SUBSCRIPTION_TIERS[o.subscriptionTier].label : null,
      status: statusOf(o),
      statusLabel: ORGANISATION_STATUSES[statusOf(o)],
    }))
    .sort(
      (a, b) =>
        b.apiRequests24h - a.apiRequests24h || b.userCount - a.userCount || a.name.localeCompare(b.name),
    )
    .slice(0, limit);
}

/** Everything the super admin dashboard shows, in one call. */
export async function getOverview({ months, limit }) {
  // Write buffered request counts first so the numbers include the last few seconds.
  await flushUsage();
  const now = new Date();
  const [activeTenants, users, trend, top] = await Promise.all([
    activeTenantStats(now),
    globalUserBase(),
    activityTrend(months, now),
    topTenants(limit, now),
  ]);
  return {
    generatedAt: now.toISOString(),
    activeTenants,
    globalUserBase: users,
    activityTrend: trend,
    topTenants: top,
  };
}
