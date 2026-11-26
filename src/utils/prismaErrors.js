/** True when a Prisma call failed because a unique constraint was violated (error code P2002). */
export function isUniqueViolation(err) {
  return err?.code === 'P2002';
}
