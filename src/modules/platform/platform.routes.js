import { Router } from 'express';
import { z } from 'zod';

import { validate } from '../../middleware/validate.js';
import { authenticate, requireSuperAdmin } from '../../middleware/auth.js';
import { getOverview } from './platform.service.js';

// Platform-wide views for super admins (the super admin dashboard).
export const platformRouter = Router();
platformRouter.use(authenticate, requireSuperAdmin);

const overviewQuery = z.object({
  // Months of activity trend to return, ending with the current month.
  months: z.coerce.number().int().min(1).max(24).default(5),
  // Rows in "Top tenants by platform usage".
  limit: z.coerce.number().int().min(1).max(50).default(5),
});

// GET /api/v1/platform/overview?months=5&limit=5
//   -> 200 {
//        generatedAt,
//        activeTenants:  { total, addedThisWeek },
//        globalUserBase: { total },
//        activityTrend:  [{ month: "2026-07", label: "Jul", requests }],
//        topTenants:     [{ id, reference, name, slug, initials, userCount, apiRequests24h,
//                           subscriptionTier, subscriptionTierLabel, status, statusLabel }]
//      }
platformRouter.get('/overview', validate({ query: overviewQuery }), async (req, res) => {
  res.json(await getOverview(req.validated.query));
});
