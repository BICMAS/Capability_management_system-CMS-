/**
 * Job role statuses whose skills profile has been agreed (reviewed and approved). Only these, and
 * only their approved skills, may be used to measure anyone: unreviewed AI suggestions never are.
 * Used by the Manager Hub and by the AI service's /roles/:id/profile.
 */
export const AGREED_PROFILE_STATUSES = Object.freeze(['APPROVED', 'PUBLISHED']);
