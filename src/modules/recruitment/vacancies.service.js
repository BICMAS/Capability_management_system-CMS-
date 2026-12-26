import { prisma } from '../../lib/prisma.js';
import { notify } from '../../lib/notify.js';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import { has, need, actorName, claim, day, today, toDate, emailsWhere, DEFAULT_CONSENT } from './common.js';
import { checkApprover, approvers } from './orgAssessments.service.js';
import { usable } from './assessmentVersions.js';
import { inDepartment } from '../../lib/departments.js';

export const STAGES = [
  'new',
  'screening',
  'assessment',
  'interview',
  'offer',
  'hired',
  'rejected',
  'withdrawn',
];
const EDITABLE = ['draft', 'returned'];
// Fields that can still change once a vacancy is approved or live.
const LIVE_FIELDS = ['closingDate', 'openings', 'hiringManagerUserId'];

export const canViewAll = (auth) => has(auth, 'recruitment.view') || has(auth, 'recruitment.manage');

/** Vacancies the user can see: all with recruitment.view/manage, otherwise those they are hiring manager for. */
export const visibleWhere = (auth) => ({
  organisationId: auth.organisationId,
  ...(!canViewAll(auth) && { hiringManagerUserId: auth.userId }),
});

export const publicUrlOf = (slug, id) => `${env.APP_URL}/careers/${slug}/vacancies/${id}`;

const include = {
  jobRole: { select: { id: true, title: true } },
  department: { select: { id: true, name: true } },
  assessment: {
    select: { id: true, name: true, status: true, version: true, durationMinutes: true, passMark: true },
  },
  interviewQuestionSet: { select: { id: true, name: true, status: true, version: true } },
  organisation: { select: { slug: true } },
};

async function people(ids) {
  const users = await prisma.user.findMany({
    where: { id: { in: [...new Set(ids.filter(Boolean))] } },
    select: { id: true, firstName: true, lastName: true, email: true },
  });
  return new Map(
    users.map((u) => [u.id, { id: u.id, name: `${u.firstName} ${u.lastName}`.trim(), email: u.email }]),
  );
}

async function present(vacancies) {
  const ids = vacancies.map((v) => v.id);
  const [users, counts] = await Promise.all([
    people(vacancies.flatMap((v) => [v.hiringManagerUserId, v.createdById])),
    prisma.application.groupBy({
      by: ['vacancyId', 'status'],
      where: { vacancyId: { in: ids } },
      _count: true,
    }),
  ]);
  return vacancies.map((v) => {
    const pipeline = Object.fromEntries(STAGES.map((s) => [s, 0]));
    for (const c of counts.filter((x) => x.vacancyId === v.id)) pipeline[c.status] = c._count;
    const isOpen = v.status === 'published' && (!v.closingDate || day(v.closingDate) >= today());
    return {
      id: v.id,
      title: v.title,
      description: v.description,
      // null when the vacancy uses the default wording (defaultConsentText)
      consentText: v.consentText ?? null,
      defaultConsentText: DEFAULT_CONSENT,
      location: v.location,
      employmentType: v.employmentType,
      workplace: v.workplace,
      salary:
        v.salaryMin || v.salaryMax ? { min: v.salaryMin, max: v.salaryMax, currency: v.currency } : null,
      openings: v.openings,
      closingDate: day(v.closingDate),
      status: v.status,
      acceptingApplications: isOpen,
      returnNote: v.returnNote,
      jobRole: v.jobRole,
      department: v.department,
      assessment: v.assessment,
      interview: {
        enabled: v.interviewEnabled,
        passMark: v.interviewPassMark,
        questionSet: v.interviewQuestionSet,
      },
      camera: v.camera,
      hiringManager: users.get(v.hiringManagerUserId) ?? null,
      createdBy: users.get(v.createdById) ?? null,
      applications: Object.values(pipeline).reduce((a, b) => a + b, 0),
      pipeline,
      publicUrl: ['published', 'paused'].includes(v.status) ? publicUrlOf(v.organisation.slug, v.id) : null,
      submittedAt: v.submittedAt,
      decidedAt: v.decidedAt,
      publishedAt: v.publishedAt,
      closedAt: v.closedAt,
      closeReason: v.closeReason,
      createdAt: v.createdAt,
      updatedAt: v.updatedAt,
    };
  });
}

export async function find(auth, id) {
  const v = await prisma.vacancy.findFirst({ where: { id, ...visibleWhere(auth) }, include });
  if (!v) throw AppError.notFound('Vacancy not found');
  return v;
}

export async function list(auth, { status, search, departmentId, page, pageSize }) {
  const where = {
    ...visibleWhere(auth),
    ...(status && { status }),
    ...(departmentId && { departmentId: await inDepartment(auth.organisationId, departmentId) }),
    ...(search && { title: { contains: search, mode: 'insensitive' } }),
  };
  const [total, rows, byStatus] = await Promise.all([
    prisma.vacancy.count({ where }),
    prisma.vacancy.findMany({
      where,
      include,
      orderBy: { updatedAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.vacancy.groupBy({ by: ['status'], where: visibleWhere(auth), _count: true }),
  ]);
  const counts = Object.fromEntries(
    ['draft', 'awaiting_approval', 'returned', 'approved', 'published', 'paused', 'closed'].map((s) => [
      s,
      0,
    ]),
  );
  for (const g of byStatus) counts[g.status] = g._count;
  return {
    vacancies: await present(rows),
    counts,
    pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
  };
}

/** Every email sent to candidates about this vacancy (applications and CV bank invitations), newest first. */
export async function emails(auth, id) {
  await find(auth, id);
  return emailsWhere({ vacancyId: id });
}

export async function get(auth, id) {
  return (await present([await find(auth, id)]))[0];
}

/** Checks the links (job role, department, assessment, hiring manager) belong to the organisation. */
async function checkLinks(auth, data) {
  const org = auth.organisationId;
  if (data.jobRoleId) {
    const r = await prisma.jobRole.findFirst({
      where: { id: data.jobRoleId, organisationId: org },
      select: { id: true },
    });
    if (!r) throw new AppError(422, 'UNKNOWN_JOB_ROLE', 'Choose a job role in your organisation');
  }
  if (data.departmentId) {
    const d = await prisma.department.findFirst({
      where: { id: data.departmentId, organisationId: org },
      select: { id: true },
    });
    if (!d) throw new AppError(422, 'UNKNOWN_DEPARTMENT', 'Choose a department in your organisation');
  }
  if (data.assessmentId) {
    const a = await prisma.orgAssessment.findFirst({
      where: { id: data.assessmentId, organisationId: org },
      select: { status: true, version: true },
    });
    if (!a || !usable(a)) {
      throw new AppError(422, 'ASSESSMENT_NOT_APPROVED', 'Choose an approved recruitment assessment');
    }
  }
  if (data.interview?.questionSetId) {
    const a = await prisma.orgAssessment.findFirst({
      where: { id: data.interview.questionSetId, organisationId: org },
      select: { status: true, version: true },
    });
    if (!a || !usable(a)) {
      throw new AppError(
        422,
        'QUESTION_SET_NOT_APPROVED',
        'Choose an approved assessment for the interview questions',
      );
    }
  }
  if (data.hiringManagerUserId) {
    const u = await prisma.user.findFirst({
      where: { id: data.hiringManagerUserId, organisationId: org, isActive: true },
      select: { id: true },
    });
    if (!u)
      throw new AppError(422, 'UNKNOWN_USER', 'Choose an active user in your organisation as hiring manager');
  }
  const min = data.salaryMin;
  const max = data.salaryMax;
  if (typeof min === 'number' && typeof max === 'number' && min > max) {
    throw new AppError(422, 'SALARY_RANGE', 'The minimum salary is above the maximum');
  }
}

// The API's { interview: { enabled, passMark, questionSetId } } as vacancy columns.
function columns({ interview, ...data }) {
  if (!interview) return data;
  return {
    ...data,
    interviewEnabled: interview.enabled,
    interviewPassMark: interview.passMark,
    interviewQuestionSetId: interview.questionSetId,
  };
}

export async function create(auth, data) {
  need(auth, 'recruitment.manage');
  await checkLinks(auth, data);
  // A title can come from the job role.
  let title = data.title;
  if (!title && data.jobRoleId) {
    title = (await prisma.jobRole.findUnique({ where: { id: data.jobRoleId }, select: { title: true } }))
      .title;
  }
  if (!title) throw AppError.badRequest('Give a title or choose a job role');
  const v = await prisma.vacancy.create({
    data: {
      ...columns(data),
      title,
      closingDate: toDate(data.closingDate),
      organisationId: auth.organisationId,
      createdById: auth.userId,
    },
  });
  return get(auth, v.id);
}

export async function update(auth, id, data) {
  need(auth, 'recruitment.manage');
  const v = await find(auth, id);
  if (v.status === 'closed') throw new AppError(409, 'VACANCY_CLOSED', 'Closed vacancies cannot be changed');
  if (!EDITABLE.includes(v.status)) {
    const blocked = Object.keys(data).filter((k) => !LIVE_FIELDS.includes(k));
    if (blocked.length) {
      throw new AppError(409, 'NOT_EDITABLE', `Once approved, only ${LIVE_FIELDS.join(', ')} can change`, {
        fields: blocked,
      });
    }
  }
  if (data.closingDate && data.closingDate < today()) {
    throw new AppError(422, 'PAST_DATE', 'The closing date has passed');
  }
  await checkLinks(auth, { salaryMin: v.salaryMin, salaryMax: v.salaryMax, ...data });
  await prisma.vacancy.update({
    where: { id: v.id },
    data: {
      ...columns(data),
      ...(data.closingDate !== undefined && { closingDate: toDate(data.closingDate) }),
    },
  });
  return get(auth, v.id);
}

export async function remove(auth, id) {
  need(auth, 'recruitment.manage');
  const v = await find(auth, id);
  if (v.status !== 'draft')
    throw new AppError(409, 'NOT_DRAFT', 'Only drafts can be deleted; close the vacancy instead');
  await prisma.vacancy.delete({ where: { id: v.id } });
}

export async function submit(auth, id) {
  need(auth, 'recruitment.manage');
  const v = await find(auth, id);
  if (!EDITABLE.includes(v.status))
    throw new AppError(409, 'NOT_EDITABLE', 'Only draft or returned vacancies can be submitted');
  const missing = ['description', 'location'].filter((k) => !v[k]?.trim());
  if (missing.length) {
    throw new AppError(422, 'INCOMPLETE', `Add the ${missing.join(' and ')} before submitting`, {
      fields: missing,
    });
  }
  if (v.assessment && !usable(v.assessment)) {
    throw new AppError(422, 'ASSESSMENT_NOT_APPROVED', 'The linked assessment is no longer approved');
  }
  if (v.interviewEnabled) {
    if (!v.interviewQuestionSet || v.interviewPassMark === null) {
      throw new AppError(
        422,
        'INCOMPLETE',
        'Choose the interview questions and pass mark before submitting',
        {
          fields: ['interview'],
        },
      );
    }
    if (!usable(v.interviewQuestionSet)) {
      throw new AppError(422, 'QUESTION_SET_NOT_APPROVED', 'The interview questions are no longer approved');
    }
  }
  await claim(
    'vacancy',
    v.id,
    EDITABLE,
    {
      status: 'awaiting_approval',
      submittedAt: new Date(),
      submittedById: auth.userId,
      returnNote: null,
    },
    'The vacancy has already been submitted',
  );
  await notify(auth.organisationId, await approvers(auth.organisationId, auth.userId), {
    kind: 'vacancy_submitted',
    title: `${await actorName(auth.userId)} submitted the vacancy "${v.title}" for approval`,
    link: `/recruitment/vacancies/${v.id}`,
  });
  return get(auth, v.id);
}

export async function decide(auth, id, approve, note) {
  const v = await find(auth, id);
  if (v.status !== 'awaiting_approval')
    throw new AppError(409, 'NOT_AWAITING_APPROVAL', 'This vacancy is not awaiting approval');
  checkApprover(auth, v.submittedById);
  await claim(
    'vacancy',
    v.id,
    ['awaiting_approval'],
    {
      status: approve ? 'approved' : 'returned',
      returnNote: approve ? null : note,
      decidedAt: new Date(),
      decidedById: auth.userId,
    },
    'Someone else has already decided',
  );
  if (v.submittedById) {
    await notify(auth.organisationId, [v.submittedById], {
      kind: approve ? 'vacancy_approved' : 'vacancy_returned',
      title: approve
        ? `The vacancy "${v.title}" was approved`
        : `The vacancy "${v.title}" was returned: ${note}`,
      link: `/recruitment/vacancies/${v.id}`,
    });
  }
  return get(auth, v.id);
}

const MOVES = {
  publish: { from: ['approved', 'paused'], to: 'published' },
  pause: { from: ['published'], to: 'paused' },
  close: { from: ['approved', 'published', 'paused'], to: 'closed' },
};

/**
 * publish (approved or paused), pause (published) or close (approved, published or paused). Closing
 * keeps the reason given.
 */
export async function move(auth, id, action, { reason } = {}) {
  need(auth, 'recruitment.manage');
  const v = await find(auth, id);
  const { from, to } = MOVES[action];
  if (!from.includes(v.status)) {
    throw new AppError(
      409,
      'INVALID_STATUS',
      `A ${v.status.replace('_', ' ')} vacancy cannot be ${action === 'publish' ? 'published' : `${action}d`}`,
    );
  }
  if (action === 'publish' && v.closingDate && day(v.closingDate) < today()) {
    throw new AppError(422, 'PAST_DATE', 'The closing date has passed; change it first');
  }
  await claim(
    'vacancy',
    v.id,
    from,
    {
      status: to,
      ...(action === 'publish' && !v.publishedAt && { publishedAt: new Date() }),
      ...(action === 'close' && { closedAt: new Date(), closeReason: reason || null }),
    },
    'The vacancy has changed; reload it',
  );
  return get(auth, v.id);
}
