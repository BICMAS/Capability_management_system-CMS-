import { Router } from 'express';
import { healthRouter } from '../modules/health/health.routes.js';
import { authRouter } from '../modules/auth/auth.routes.js';
import { organisationRouter } from '../modules/organisations/organisations.routes.js';
import { roleRouter } from '../modules/roles/roles.routes.js';
import { userRouter } from '../modules/users/users.routes.js';
import { tenantRouter } from '../modules/tenants/tenants.routes.js';
import { platformRouter } from '../modules/platform/platform.routes.js';

export const apiRouter = Router();

apiRouter.use('/health', healthRouter);
apiRouter.use('/auth', authRouter);
apiRouter.use('/tenants', tenantRouter); // public: does a tenant slug exist?
apiRouter.use('/organisations', organisationRouter); // super admin only
apiRouter.use('/platform', platformRouter); // super admin dashboard
apiRouter.use('/roles', roleRouter);
apiRouter.use('/users', userRouter);

// Feature modules are mounted here as they are built, e.g.:
// apiRouter.use('/skills', skillRouter);
