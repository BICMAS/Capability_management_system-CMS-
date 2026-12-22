import { Router } from 'express';
import { healthRouter } from '../modules/health/health.routes.js';
import { authRouter, ssoRouter } from '../modules/auth/auth.routes.js';
import { organisationRouter } from '../modules/organisations/organisations.routes.js';
import { roleRouter } from '../modules/roles/roles.routes.js';
import { userRouter } from '../modules/users/users.routes.js';
import { tenantRouter } from '../modules/tenants/tenants.routes.js';
import { platformRouter } from '../modules/platform/platform.routes.js';
import { structureRouter } from '../modules/structure/structure.routes.js';
import { skillRouter, settingsRouter } from '../modules/settings/settings.routes.js';
import { jobRoleRouter } from '../modules/jobRoles/jobRoles.routes.js';
import { assessmentTemplateRouter } from '../modules/assessmentTemplates/assessmentTemplates.routes.js';
import { employeeRouter } from '../modules/employees/employees.routes.js';
import { employeeChangeRouter } from '../modules/employeeChanges/employeeChanges.routes.js';
import { avatarRouter } from '../modules/avatar/avatar.routes.js';
import {
  cycleRouter,
  assessmentRouter,
  disagreementRouter,
} from '../modules/assessments/assessments.routes.js';
import { managerRouter, meRouter } from '../modules/capabilities/capabilities.routes.js';
import { growthRouter } from '../modules/growth/growth.routes.js';
import { notificationRouter } from '../modules/notifications/notifications.routes.js';
import {
  learningRouter,
  trainingRouter,
  developmentPlanRouter,
} from '../modules/learning/learning.routes.js';
import { insightsRouter } from '../modules/insights/insights.routes.js';
import { orgAssessmentRouter } from '../modules/recruitment/orgAssessments.routes.js';
import { vacancyRouter, applicationRouter } from '../modules/recruitment/vacancies.routes.js';
import { cvBankRouter } from '../modules/recruitment/cvBank.routes.js';
import { publicRecruitmentRouter } from '../modules/recruitment/public.routes.js';
import {
  talentAssessmentRouter,
  myTalentAssessmentRouter,
} from '../modules/talentAssessments/talentAssessments.routes.js';

export const apiRouter = Router();

apiRouter.use('/health', healthRouter);
apiRouter.use('/auth', authRouter);
apiRouter.use('/tenants', tenantRouter); // public: does a tenant slug exist?
apiRouter.use('/organisations', organisationRouter); // super admin only
apiRouter.use('/platform', platformRouter); // super admin dashboard
apiRouter.use('/roles', roleRouter);
apiRouter.use('/users', userRouter);
apiRouter.use('/org/sso', ssoRouter); // sign-in settings (before /org)
apiRouter.use('/org/settings', settingsRouter); // organisation settings and branding
apiRouter.use('/org', structureRouter); // organisation structure (HR Admin)
apiRouter.use('/job-roles', jobRoleRouter); // positions in departments (not access roles)
apiRouter.use('/employees', employeeRouter); // the workforce
apiRouter.use('/employee-changes', employeeChangeRouter); // two-person approval of employee changes
apiRouter.use('/manager', managerRouter); // Manager Hub: the signed-in manager's direct reports
apiRouter.use('/me', meRouter); // the signed-in employee's own record
apiRouter.use('/me', growthRouter); // goals, personal evidence, timeline
apiRouter.use('/me', myTalentAssessmentRouter); // talent assessments given to me (BE-072)
apiRouter.use('/notifications', notificationRouter); // in-app notifications
apiRouter.use('/learning', learningRouter); // L&D library
apiRouter.use('/training-plan', trainingRouter); // training allocated to employees
apiRouter.use('/development-plans', developmentPlanRouter); // per-employee development plans
apiRouter.use('/insights', insightsRouter); // organisation insights
apiRouter.use('/assessment-cycles', cycleRouter); // capability assessment cycles
apiRouter.use('/assessments', assessmentRouter); // capability assessments
apiRouter.use('/disagreements', disagreementRouter); // open second reviews
apiRouter.use('/avatar', avatarRouter); // video avatar session tokens
apiRouter.use('/assessment-templates', assessmentTemplateRouter); // master templates (super admin)

// Feature modules are mounted here as they are built, e.g.:
apiRouter.use('/skills', skillRouter); // skills library and level framework
apiRouter.use('/org-assessments', orgAssessmentRouter);
apiRouter.use('/vacancies', vacancyRouter);
apiRouter.use('/applications', applicationRouter);
apiRouter.use('/cv-bank', cvBankRouter);
apiRouter.use('/public', publicRecruitmentRouter);
apiRouter.use('/talent/assessments', talentAssessmentRouter); // AI Talent Assessment
