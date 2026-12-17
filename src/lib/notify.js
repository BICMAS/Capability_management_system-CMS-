import { prisma } from './prisma.js';
import { logger } from './logger.js';

/**
 * Creates in-app notifications. Never throws: a failed notification must not undo the action
 * that caused it, so errors are logged instead.
 *
 *   await notify(orgId, [userId], { kind: 'results_released', title: '...', link: '/assessments/<id>' })
 */
export async function notify(organisationId, userIds, { kind, title, body = null, link = null }) {
  const to = [...new Set(userIds.filter(Boolean))];
  if (!organisationId || to.length === 0) return;
  try {
    await prisma.notification.createMany({
      data: to.map((userId) => ({ organisationId, userId, kind, title, body, link })),
    });
  } catch (err) {
    logger.error({ err, kind }, 'Failed to create notifications');
  }
}
