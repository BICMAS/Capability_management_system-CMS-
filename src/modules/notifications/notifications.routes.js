import { Router } from 'express';
import { z } from 'zod';

import { prisma } from '../../lib/prisma.js';
import { validate } from '../../middleware/validate.js';
import { authenticate } from '../../middleware/auth.js';
import { AppError } from '../../utils/AppError.js';

/** The signed-in user's notifications: /api/v1/notifications */
export const notificationRouter = Router();
notificationRouter.use(authenticate, (req, _res, next) =>
  next(req.auth.organisationId ? undefined : AppError.forbidden()),
);

const select = { id: true, kind: true, title: true, body: true, link: true, readAt: true, createdAt: true };
const present = (n) => ({ ...n, isRead: Boolean(n.readAt) });

const listQuery = z.object({
  unread: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  // Paging: pass the createdAt of the last notification you have.
  before: z.iso.datetime({ error: 'before is an ISO date-time' }).optional(),
});

// GET /notifications?unread=&limit=&before= -> { notifications, unreadCount, nextBefore }
notificationRouter.get('/', validate({ query: listQuery }), async (req, res) => {
  const { unread, limit, before } = req.validated.query;
  const userId = req.auth.userId;
  const [list, unreadCount] = await Promise.all([
    prisma.notification.findMany({
      where: {
        userId,
        ...(unread && { readAt: null }),
        ...(before && { createdAt: { lt: new Date(before) } }),
      },
      select,
      orderBy: { createdAt: 'desc' },
      take: limit + 1,
    }),
    prisma.notification.count({ where: { userId, readAt: null } }),
  ]);
  const page = list.slice(0, limit);
  res.json({
    notifications: page.map(present),
    unreadCount,
    nextBefore: list.length > limit ? page.at(-1).createdAt : null,
  });
});

// POST /notifications/read-all -> { updated }
notificationRouter.post('/read-all', async (req, res) => {
  const { count } = await prisma.notification.updateMany({
    where: { userId: req.auth.userId, readAt: null },
    data: { readAt: new Date() },
  });
  res.json({ updated: count });
});

// POST /notifications/:id/read -> { notification }
notificationRouter.post(
  '/:id/read',
  validate({ params: z.object({ id: z.uuid({ error: 'Invalid id' }) }) }),
  async (req, res) => {
    const { id } = req.validated.params;
    const found = await prisma.notification.findFirst({ where: { id, userId: req.auth.userId }, select });
    if (!found) throw AppError.notFound('Notification not found');
    const notification = found.readAt
      ? found
      : await prisma.notification.update({ where: { id }, data: { readAt: new Date() }, select });
    res.json({ notification: present(notification) });
  },
);

// DELETE /notifications/:id -> 204  (dismiss one of your own; 404 for anyone else's)
notificationRouter.delete(
  '/:id',
  validate({ params: z.object({ id: z.uuid({ error: 'Invalid id' }) }) }),
  async (req, res) => {
    const { count } = await prisma.notification.deleteMany({
      where: { id: req.validated.params.id, userId: req.auth.userId },
    });
    if (!count) throw AppError.notFound('Notification not found');
    res.status(204).end();
  },
);
