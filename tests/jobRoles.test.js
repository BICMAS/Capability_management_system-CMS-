import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

vi.mock('../src/lib/prisma.js', () => {
  const model = () => ({
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    count: vi.fn(),
    groupBy: vi.fn(),
    create: vi.fn(),
    createMany: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    deleteMany: vi.fn(),
  });
  return {
    prisma: {
      user: model(),
      department: model(),
      jobRole: model(),
      jobRoleSkill: model(),
      organisation: model(),
      skill: model(),
      employee: model(),
      $transaction: vi.fn(),
      $executeRaw: vi.fn(),
      $disconnect: vi.fn(),
    },
  };
});
vi.mock('../src/lib/mailer.js', () => ({ sendMail: vi.fn() }));
vi.mock('../src/lib/aiService.js', () => ({ generateRoleProfile: vi.fn() }));

const { prisma } = await import('../src/lib/prisma.js');
const { generateRoleProfile } = await import('../src/lib/aiService.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/lib/jwt.js');

const app = createApp();
const ORG = '11111111-1111-4111-8111-111111111111';
const FIN = 'd0000000-0000-4000-8000-000000000002';
const IT = 'd0000000-0000-4000-8000-000000000001';
const ROLE = 'e0000000-0000-4000-8000-000000000001';
const ROLE2 = 'e0000000-0000-4000-8000-000000000002';

function as({ permissions = [], isSystem = false } = {}) {
  const user = {
    id: 'b0000000-0000-4000-8000-000000000009',
    organisationId: ORG,
    isSuperAdmin: false,
    isActive: true,
    organisation: { isActive: true, features: [] },
    role: { isSystem, permissions },
  };
  prisma.user.findUnique.mockImplementation(async ({ where }) => (where.id === user.id ? user : null));
  return { Authorization: `Bearer ${signAccessToken(user)}` };
}
const admin = () => as({ isSystem: true });

function dbRole(overrides = {}) {
  return {
    id: ROLE,
    title: 'Financial Analyst',
    overview: 'Analyses figures',
    status: 'NOT_PROFILED',
    isActive: true,
    profileGeneratedAt: null,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
    department: { id: FIN, name: 'Finance & Accounting', shortName: 'Finance' },
    _count: { employees: 3 },
    ...overrides,
  };
}

function dbDetail(overrides = {}) {
  return dbRole({
    jobDescription: '',
    useInternalFramework: true,
    useIndustryStandards: true,
    skills: [],
    ...overrides,
  });
}

const skill = (name, isApproved = false) => ({
  id: `s-${name}`,
  skillRef: null,
  name,
  category: null,
  description: null,
  requiredLevel: 4,
  weight: null,
  source: null,
  isApproved,
});

beforeEach(() => {
  vi.resetAllMocks();
  prisma.$executeRaw.mockResolvedValue(1);
  prisma.$transaction.mockResolvedValue([]);
});

describe('GET /api/v1/job-roles (Roles Directory)', () => {
  it('lists active roles with department, profile bucket, coverage and the summary cards', async () => {
    prisma.jobRole.findMany.mockResolvedValue([
      dbRole({ status: 'CHANGES_REQUESTED' }),
      dbRole({ id: ROLE2, title: 'Engineering Lead', status: 'APPROVED' }),
    ]);
    prisma.jobRole.groupBy.mockResolvedValue([
      { status: 'PUBLISHED', _count: { _all: 3 } },
      { status: 'APPROVED', _count: { _all: 2 } },
      { status: 'AWAITING_REVIEW', _count: { _all: 1 } },
      { status: 'NOT_PROFILED', _count: { _all: 1 } },
      { status: 'CHANGES_REQUESTED', _count: { _all: 1 } },
    ]);
    prisma.jobRoleSkill.groupBy.mockResolvedValue([
      { jobRoleId: ROLE, isApproved: true, _count: { _all: 6 } },
      { jobRoleId: ROLE, isApproved: false, _count: { _all: 8 } },
      { jobRoleId: ROLE2, isApproved: true, _count: { _all: 12 } },
    ]);

    const res = await request(app).get('/api/v1/job-roles').set(admin());
    expect(res.status).toBe(200);
    expect(res.body.summary).toEqual({
      totalRoles: 8,
      approvedProfiles: 5,
      awaitingReview: 1,
      notProfiled: 1,
      draft: 0,
      changesRequested: 1,
    });
    expect(res.body.jobRoles[0]).toMatchObject({
      id: ROLE,
      status: 'changes_requested',
      profile: 'draft',
      employeeCount: 3,
      coverage: { approved: 6, total: 14 },
      department: { id: FIN, label: 'Finance' },
    });
    expect(res.body.jobRoles[1].coverage).toEqual({ approved: 12, total: 12 });
    expect(res.body.jobRoles[0]._count).toBeUndefined();

    const query = prisma.jobRole.findMany.mock.calls[0][0];
    expect(query.where).toEqual({ organisationId: ORG, isActive: true });
    expect(query.orderBy).toEqual([{ title: 'asc' }]);
  });

  it('shows zero coverage for a role with no skills', async () => {
    prisma.jobRole.findMany.mockResolvedValue([dbRole()]);
    prisma.jobRole.groupBy.mockResolvedValue([]);
    prisma.jobRoleSkill.groupBy.mockResolvedValue([]);
    const res = await request(app).get('/api/v1/job-roles').set(admin());
    expect(res.body.jobRoles[0]).toMatchObject({
      status: 'not_profiled',
      coverage: { approved: 0, total: 0 },
    });
  });

  it('filters and sorts', async () => {
    prisma.department.findMany.mockResolvedValue([
      { id: FIN, name: 'Finance', shortName: null, parentId: null },
    ]);
    prisma.jobRole.findMany.mockResolvedValue([]);
    prisma.jobRole.groupBy.mockResolvedValue([]);
    const res = await request(app)
      .get(
        `/api/v1/job-roles?departmentId=${FIN}&status=not_profiled&search=analyst&includeInactive=true&sort=employeeCount&order=desc`,
      )
      .set(admin());
    expect(res.status).toBe(200);
    const query = prisma.jobRole.findMany.mock.calls[0][0];
    expect(query.where).toEqual({
      organisationId: ORG,
      departmentId: { in: [FIN] }, // and its sub-departments
      status: 'NOT_PROFILED',
      title: { contains: 'analyst', mode: 'insensitive' },
    });
    expect(query.orderBy).toEqual([{ employees: { _count: 'desc' } }, { title: 'asc' }]);
    expect(prisma.jobRoleSkill.groupBy).not.toHaveBeenCalled();
  });

  it.each([
    ['department', [{ department: { name: 'asc' } }, { title: 'asc' }]],
    ['updatedAt', [{ updatedAt: 'asc' }]],
  ])('sorts by %s', async (sort, orderBy) => {
    prisma.jobRole.findMany.mockResolvedValue([]);
    prisma.jobRole.groupBy.mockResolvedValue([]);
    await request(app).get(`/api/v1/job-roles?sort=${sort}`).set(admin());
    expect(prisma.jobRole.findMany.mock.calls[0][0].orderBy).toEqual(orderBy);
  });

  it('rejects an unknown status or sort', async () => {
    expect((await request(app).get('/api/v1/job-roles?status=done').set(admin())).status).toBe(400);
    expect((await request(app).get('/api/v1/job-roles?sort=salary').set(admin())).status).toBe(400);
  });

  it('needs structure.view', async () => {
    const res = await request(app).get('/api/v1/job-roles').set(as());
    expect(res.status).toBe(403);
    prisma.jobRole.findMany.mockResolvedValue([]);
    prisma.jobRole.groupBy.mockResolvedValue([]);
    const ok = await request(app)
      .get('/api/v1/job-roles')
      .set(as({ permissions: ['structure.view'] }));
    expect(ok.status).toBe(200);
  });
});

describe('GET /api/v1/job-roles/:id (Build Role Skills Profile)', () => {
  it('returns the role with its generation inputs, skills and coverage', async () => {
    prisma.jobRole.findFirst.mockResolvedValue(
      dbDetail({
        status: 'DRAFT',
        jobDescription: 'Monitors threats',
        useIndustryStandards: false,
        skills: [skill('Threat Intelligence', true), skill('Incident Response')],
      }),
    );
    const res = await request(app).get(`/api/v1/job-roles/${ROLE}`).set(admin());
    expect(res.status).toBe(200);
    expect(res.body.jobRole).toMatchObject({
      title: 'Financial Analyst',
      status: 'draft',
      jobDescription: 'Monitors threats',
      useInternalFramework: true,
      useIndustryStandards: false,
      coverage: { approved: 1, total: 2 },
    });
    expect(res.body.jobRole.skills).toHaveLength(2);
    expect(prisma.jobRole.findFirst.mock.calls[0][0].where).toEqual({ id: ROLE, organisationId: ORG });
  });

  it('404s when not found', async () => {
    prisma.jobRole.findFirst.mockResolvedValue(null);
    const res = await request(app).get(`/api/v1/job-roles/${ROLE}`).set(admin());
    expect(res.status).toBe(404);
  });
});

describe('POST /api/v1/job-roles', () => {
  it('creates a not-profiled role in a department of the organisation', async () => {
    prisma.department.findFirst.mockResolvedValue({ id: FIN });
    prisma.jobRole.findFirst.mockResolvedValue(null);
    prisma.jobRole.create.mockResolvedValue(dbRole());
    const res = await request(app)
      .post('/api/v1/job-roles')
      .set(admin())
      .send({ title: '  Financial Analyst ', departmentId: FIN, overview: 'Analyses figures' });
    expect(res.status).toBe(201);
    expect(res.body.jobRole.status).toBe('not_profiled');
    expect(prisma.department.findFirst.mock.calls[0][0].where).toEqual({ id: FIN, organisationId: ORG });
    expect(prisma.jobRole.create.mock.calls[0][0].data).toEqual({
      title: 'Financial Analyst',
      departmentId: FIN,
      overview: 'Analyses figures',
      organisationId: ORG,
      status: 'NOT_PROFILED',
    });
  });

  it('allows an empty overview', async () => {
    prisma.department.findFirst.mockResolvedValue({ id: FIN });
    prisma.jobRole.findFirst.mockResolvedValue(null);
    prisma.jobRole.create.mockResolvedValue(dbRole({ overview: '' }));
    const res = await request(app)
      .post('/api/v1/job-roles')
      .set(admin())
      .send({ title: 'Financial Analyst', departmentId: FIN });
    expect(res.status).toBe(201);
    expect(prisma.jobRole.create.mock.calls[0][0].data.overview).toBe('');
  });

  it('refuses a department from another organisation', async () => {
    prisma.department.findFirst.mockResolvedValue(null);
    const res = await request(app)
      .post('/api/v1/job-roles')
      .set(admin())
      .send({ title: 'Financial Analyst', departmentId: FIN });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('DEPARTMENT_NOT_FOUND');
    expect(prisma.jobRole.create).not.toHaveBeenCalled();
  });

  it('refuses a title already used in the department, ignoring case', async () => {
    prisma.department.findFirst.mockResolvedValue({ id: FIN });
    prisma.jobRole.findFirst.mockResolvedValue({ id: 'other' });
    const res = await request(app)
      .post('/api/v1/job-roles')
      .set(admin())
      .send({ title: 'financial analyst', departmentId: FIN });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('JOB_ROLE_EXISTS');
  });

  it('validates title and department', async () => {
    const res = await request(app).post('/api/v1/job-roles').set(admin()).send({ title: 'A' });
    expect(res.status).toBe(400);
    const paths = res.body.error.details.map((d) => d.path);
    expect(paths).toEqual(expect.arrayContaining(['title', 'departmentId']));
  });

  it('needs structure.manage', async () => {
    const res = await request(app)
      .post('/api/v1/job-roles')
      .set(as({ permissions: ['structure.view'] }))
      .send({ title: 'Financial Analyst', departmentId: FIN });
    expect(res.status).toBe(403);
  });
});

describe('PATCH /api/v1/job-roles/:id', () => {
  it('moves a role to another department after checking for a clash there', async () => {
    prisma.jobRole.findFirst
      .mockResolvedValueOnce(dbRole()) // current
      .mockResolvedValueOnce(null) // no clash in IT
      .mockResolvedValueOnce(
        dbDetail({ department: { id: IT, name: 'Information Technology', shortName: 'IT' } }),
      );
    prisma.department.findFirst.mockResolvedValue({ id: IT });
    prisma.jobRole.update.mockResolvedValue({ id: ROLE });
    const res = await request(app).patch(`/api/v1/job-roles/${ROLE}`).set(admin()).send({ departmentId: IT });
    expect(res.status).toBe(200);
    expect(res.body.jobRole.department.label).toBe('IT');
    expect(prisma.jobRole.findFirst.mock.calls[1][0].where).toMatchObject({
      departmentId: IT,
      title: { equals: 'Financial Analyst', mode: 'insensitive' },
      id: { not: ROLE },
    });
  });

  it('saves the job description and knowledge sources', async () => {
    prisma.jobRole.findFirst
      .mockResolvedValueOnce(dbRole())
      .mockResolvedValueOnce(dbDetail({ jobDescription: 'Monitors threats', useIndustryStandards: false }));
    prisma.jobRole.update.mockResolvedValue({ id: ROLE });
    const res = await request(app)
      .patch(`/api/v1/job-roles/${ROLE}`)
      .set(admin())
      .send({ jobDescription: '  Monitors threats ', useIndustryStandards: false });
    expect(res.status).toBe(200);
    expect(prisma.jobRole.update.mock.calls[0][0].data).toEqual({
      jobDescription: 'Monitors threats',
      useIndustryStandards: false,
    });
    expect(res.body.jobRole.useIndustryStandards).toBe(false);
  });

  it('deactivates a role without title checks', async () => {
    prisma.jobRole.findFirst
      .mockResolvedValueOnce(dbRole())
      .mockResolvedValueOnce(dbDetail({ isActive: false }));
    prisma.jobRole.update.mockResolvedValue({ id: ROLE });
    const res = await request(app).patch(`/api/v1/job-roles/${ROLE}`).set(admin()).send({ isActive: false });
    expect(res.status).toBe(200);
    expect(res.body.jobRole.isActive).toBe(false);
    expect(prisma.jobRole.findFirst).toHaveBeenCalledTimes(2);
  });

  it('rejects an empty body', async () => {
    const res = await request(app).patch(`/api/v1/job-roles/${ROLE}`).set(admin()).send({});
    expect(res.status).toBe(400);
  });
});

describe('POST /api/v1/job-roles/:id/profile/generate', () => {
  const inputs = {
    id: ROLE,
    title: 'Cyber Security Analyst',
    overview: 'Monitors threat landscape and maintains control frameworks.',
    jobDescription: 'Responsible for SOC monitoring.',
    useInternalFramework: true,
    useIndustryStandards: true,
    department: { name: 'Information Technology' },
  };
  const generated = [
    {
      skillRef: 'SCTY',
      name: 'Information security',
      category: 'Security',
      description: null,
      requiredLevel: 4,
      weight: 1,
      source: 'industry_standards',
    },
    {
      skillRef: null,
      name: 'Incident response',
      category: null,
      description: null,
      requiredLevel: 3,
      weight: null,
      source: null,
    },
  ];

  it('saves the inputs, generates skills and makes the role a draft', async () => {
    prisma.jobRole.findFirst
      .mockResolvedValueOnce(dbRole()) // update: current
      .mockResolvedValueOnce(dbDetail()) // update: result
      .mockResolvedValueOnce(inputs) // generation inputs
      .mockResolvedValueOnce(
        dbDetail({ status: 'DRAFT', skills: [skill('Information security'), skill('Incident response')] }),
      );
    prisma.jobRole.update.mockResolvedValue({ id: ROLE });
    generateRoleProfile.mockResolvedValue({ skills: generated, objective: null, jobDescription: null });

    const res = await request(app)
      .post(`/api/v1/job-roles/${ROLE}/profile/generate`)
      .set(admin())
      .send({ jobDescription: 'Responsible for SOC monitoring.', useIndustryStandards: true });

    expect(res.status).toBe(200);
    expect(res.body.jobRole).toMatchObject({ status: 'draft', coverage: { approved: 0, total: 2 } });
    expect(prisma.jobRole.update.mock.calls[0][0].data).toEqual({
      jobDescription: 'Responsible for SOC monitoring.',
      useIndustryStandards: true,
    });
    expect(generateRoleProfile).toHaveBeenCalledWith(
      expect.objectContaining({
        organisationId: ORG,
        role: {
          id: ROLE,
          title: 'Cyber Security Analyst',
          department: 'Information Technology',
          objective: 'Monitors threat landscape and maintains control frameworks.',
        },
        jobDescription: 'Responsible for SOC monitoring.',
        sources: { internalFramework: true, industryStandards: true },
        // The user's own token is passed on, so the AI service knows who is asking.
        accessToken: expect.stringMatching(/^eyJ/),
      }),
    );
    expect(prisma.jobRoleSkill.deleteMany).toHaveBeenCalledWith({ where: { jobRoleId: ROLE } });
    expect(prisma.jobRoleSkill.createMany.mock.calls[0][0].data).toEqual([
      { ...generated[0], jobRoleId: ROLE, sortOrder: 0 },
      { ...generated[1], jobRoleId: ROLE, sortOrder: 1 },
    ]);
    expect(prisma.jobRole.update.mock.calls[1][0].data).toEqual({
      status: 'DRAFT',
      profileGeneratedAt: expect.any(Date),
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('works with an empty body, using what is saved', async () => {
    prisma.jobRole.findFirst
      .mockResolvedValueOnce(inputs)
      .mockResolvedValueOnce(dbDetail({ status: 'DRAFT' }));
    generateRoleProfile.mockResolvedValue({ skills: generated, objective: null, jobDescription: null });
    const res = await request(app).post(`/api/v1/job-roles/${ROLE}/profile/generate`).set(admin());
    expect(res.status).toBe(200);
    expect(prisma.jobRole.update).toHaveBeenCalledTimes(1); // only the status change
  });

  it('generates from the title alone, keeping the suggested objective and job description', async () => {
    prisma.jobRole.findFirst
      .mockResolvedValueOnce({ ...inputs, jobDescription: '', overview: '' })
      .mockResolvedValueOnce(dbDetail({ status: 'DRAFT' }));
    generateRoleProfile.mockResolvedValue({
      skills: generated,
      objective: 'Keeps the organisation safe from cyber threats.',
      jobDescription: 'Monitors alerts and leads incident response.',
    });
    const res = await request(app).post(`/api/v1/job-roles/${ROLE}/profile/generate`).set(admin());
    expect(res.status).toBe(200);
    expect(generateRoleProfile.mock.calls[0][0]).toMatchObject({
      role: { objective: '' },
      jobDescription: '',
    });
    expect(prisma.jobRole.update.mock.calls[0][0].data).toEqual({
      status: 'DRAFT',
      profileGeneratedAt: expect.any(Date),
      overview: 'Keeps the organisation safe from cyber threats.',
      jobDescription: 'Monitors alerts and leads incident response.',
    });
  });

  it('never replaces an objective or job description someone wrote', async () => {
    prisma.jobRole.findFirst
      .mockResolvedValueOnce(inputs)
      .mockResolvedValueOnce(dbDetail({ status: 'DRAFT' }));
    generateRoleProfile.mockResolvedValue({
      skills: generated,
      objective: 'Other objective',
      jobDescription: 'Other text',
    });
    const res = await request(app).post(`/api/v1/job-roles/${ROLE}/profile/generate`).set(admin());
    expect(res.status).toBe(200);
    expect(prisma.jobRole.update.mock.calls[0][0].data).toEqual({
      status: 'DRAFT',
      profileGeneratedAt: expect.any(Date),
    });
  });

  it('needs a knowledge source', async () => {
    prisma.jobRole.findFirst.mockResolvedValueOnce({
      ...inputs,
      useInternalFramework: false,
      useIndustryStandards: false,
    });
    const res = await request(app).post(`/api/v1/job-roles/${ROLE}/profile/generate`).set(admin());
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('KNOWLEDGE_SOURCE_REQUIRED');
  });

  it('keeps the existing profile when the AI service fails', async () => {
    const { AppError } = await import('../src/utils/AppError.js');
    prisma.jobRole.findFirst.mockResolvedValueOnce(inputs);
    generateRoleProfile.mockRejectedValue(new AppError(503, 'AI_UNAVAILABLE', 'not available'));
    const res = await request(app).post(`/api/v1/job-roles/${ROLE}/profile/generate`).set(admin());
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('AI_UNAVAILABLE');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('treats an empty suggestion as a failure', async () => {
    prisma.jobRole.findFirst.mockResolvedValueOnce(inputs);
    generateRoleProfile.mockResolvedValue({ skills: [], objective: null, jobDescription: null });
    const res = await request(app).post(`/api/v1/job-roles/${ROLE}/profile/generate`).set(admin());
    expect(res.status).toBe(502);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('needs structure.manage', async () => {
    const res = await request(app)
      .post(`/api/v1/job-roles/${ROLE}/profile/generate`)
      .set(as({ permissions: ['structure.view'] }));
    expect(res.status).toBe(403);
  });
});

describe('POST /api/v1/job-roles/extract-text', () => {
  it('returns the text of a text file', async () => {
    const res = await request(app)
      .post('/api/v1/job-roles/extract-text')
      .set(admin())
      .attach('file', Buffer.from('Cyber Security Analyst\r\n\r\n\r\n\r\nMonitors threats.  \n'), 'jd.txt');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      fileName: 'jd.txt',
      characters: 41,
      text: 'Cyber Security Analyst\n\nMonitors threats.',
    });
  });

  it('refuses other file types', async () => {
    const res = await request(app)
      .post('/api/v1/job-roles/extract-text')
      .set(admin())
      .attach('file', Buffer.from('MZ binary'), 'tool.exe');
    expect(res.status).toBe(415);
    expect(res.body.error.code).toBe('UNSUPPORTED_FILE');
  });

  it('says when no text was found', async () => {
    const res = await request(app)
      .post('/api/v1/job-roles/extract-text')
      .set(admin())
      .attach('file', Buffer.from('   \n  '), 'empty.txt');
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('NO_TEXT_FOUND');
  });

  it('refuses files over 10 MB', async () => {
    const res = await request(app)
      .post('/api/v1/job-roles/extract-text')
      .set(admin())
      .attach('file', Buffer.alloc(10 * 1024 * 1024 + 1, 'a'), 'big.txt');
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('FILE_TOO_LARGE');
  });

  it('needs a file', async () => {
    const res = await request(app).post('/api/v1/job-roles/extract-text').set(admin());
    expect(res.status).toBe(400);
  });
});

describe('DELETE /api/v1/job-roles/:id', () => {
  it('refuses a role employees were mapped to', async () => {
    prisma.jobRole.findFirst.mockResolvedValue(dbRole());
    prisma.employee.count.mockResolvedValue(2);
    const res = await request(app).delete(`/api/v1/job-roles/${ROLE}`).set(admin());
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'JOB_ROLE_IN_USE', details: { employees: 2 } });
    expect(prisma.jobRole.delete).not.toHaveBeenCalled();
  });

  it('deletes an unused role', async () => {
    prisma.jobRole.findFirst.mockResolvedValue(dbRole());
    prisma.employee.count.mockResolvedValue(0);
    prisma.jobRole.delete.mockResolvedValue({});
    const res = await request(app).delete(`/api/v1/job-roles/${ROLE}`).set(admin());
    expect(res.status).toBe(204);
    expect(prisma.jobRole.delete).toHaveBeenCalledWith({ where: { id: ROLE } });
  });
});

describe('POST /api/v1/job-roles/bulk', () => {
  const row = (overrides = {}) => ({
    title: 'Data Analyst',
    departmentId: IT,
    overview: 'Turns business data into reports.',
    ...overrides,
  });
  const created = (data, i) =>
    dbRole({ id: `e0000000-0000-4000-8000-00000000010${i}`, title: data.title, status: data.status });

  function setup({ existing = [], library = [], skillAddition = 'library_or_custom' } = {}) {
    prisma.department.findMany.mockResolvedValue([{ id: IT }, { id: FIN }]);
    prisma.jobRole.findMany.mockResolvedValue(existing);
    prisma.skill.findMany.mockResolvedValue(library);
    prisma.organisation.findUnique.mockResolvedValue({
      profileVerification: 'approval_required',
      skillAddition,
    });
    prisma.jobRole.create.mockImplementation((args) => args);
    prisma.$transaction.mockImplementation(async (ops) => ops.map((op, i) => created(op.data, i)));
  }

  it('creates every role in one transaction: drafts with skills, not profiled without', async () => {
    setup({ library: [{ name: 'Data Modelling', ref: 'DTAN', nameKey: 'data modelling' }] });
    const res = await request(app)
      .post('/api/v1/job-roles/bulk')
      .set(admin())
      .send({
        roles: [
          row({
            skills: [
              { name: 'data  modelling', category: 'technical', requiredLevel: 4 },
              { name: 'Communication', category: 'behavioural' },
            ],
          }),
          row({ title: 'Payroll Officer', departmentId: FIN }),
        ],
      });
    expect(res.status).toBe(201);
    expect(res.body.created).toBe(2);
    expect(res.body.jobRoles.map((r) => [r.title, r.status])).toEqual([
      ['Data Analyst', 'draft'],
      ['Payroll Officer', 'not_profiled'],
    ]);
    expect(res.body.jobRoles[0].coverage).toEqual({ approved: 2, total: 2 });

    const [first, second] = prisma.jobRole.create.mock.calls.map(([args]) => args.data);
    expect(first).toMatchObject({ organisationId: ORG, departmentId: IT, status: 'DRAFT' });
    expect(first.skills.create).toEqual([
      expect.objectContaining({
        name: 'Data Modelling',
        skillRef: 'DTAN',
        requiredLevel: 4,
        isApproved: true,
        sortOrder: 0,
      }),
      expect.objectContaining({ name: 'Communication', requiredLevel: null, sortOrder: 1 }),
    ]);
    expect(second).toMatchObject({ status: 'NOT_PROFILED', overview: 'Turns business data into reports.' });
    expect(second.skills).toBeUndefined();
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('creates nothing and lists every bad row', async () => {
    setup({ existing: [{ departmentId: FIN, title: 'payroll officer' }] });
    const res = await request(app)
      .post('/api/v1/job-roles/bulk')
      .set(admin())
      .send({
        roles: [
          row(),
          row({ title: 'Payroll  Officer', departmentId: FIN }),
          row({ title: 'DATA ANALYST' }),
          row({ title: 'Tester', departmentId: 'd0000000-0000-4000-8000-000000000099' }),
          row({
            title: 'Engineer',
            skills: [
              { name: 'Python', category: 'technical', requiredLevel: 3 },
              { name: 'python', category: 'technical', requiredLevel: 4 },
            ],
          }),
        ],
      });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('ROLES_INVALID');
    expect(res.body.error.message).toBe('4 of 5 rows have problems. Nothing was created.');
    expect(res.body.error.details.rows).toEqual([
      {
        row: 2,
        title: 'Payroll  Officer',
        problems: ['This department already has a role named "Payroll  Officer"'],
      },
      { row: 3, title: 'DATA ANALYST', problems: ['"DATA ANALYST" is repeated (also row 1)'] },
      { row: 4, title: 'Tester', problems: ['The department does not exist'] },
      { row: 5, title: 'Engineer', problems: ['"python" is listed twice'] },
    ]);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('with the library-only rule, refuses skills not in the library', async () => {
    setup({ skillAddition: 'library_only' });
    const res = await request(app)
      .post('/api/v1/job-roles/bulk')
      .set(admin())
      .send({ roles: [row({ skills: [{ name: 'Juggling', category: 'technical', requiredLevel: 2 }] })] });
    expect(res.status).toBe(422);
    expect(res.body.error.details.rows[0].problems).toEqual(['"Juggling" is not in the skills library']);
  });

  it('says to try again when a title is taken meanwhile', async () => {
    setup();
    prisma.$transaction.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }));
    const res = await request(app)
      .post('/api/v1/job-roles/bulk')
      .set(admin())
      .send({ roles: [row()] });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('JOB_ROLE_EXISTS');
  });

  it('validates the rows', async () => {
    const empty = await request(app).post('/api/v1/job-roles/bulk').set(admin()).send({ roles: [] });
    expect(empty.status).toBe(400);
    const tooMany = await request(app)
      .post('/api/v1/job-roles/bulk')
      .set(admin())
      .send({ roles: Array.from({ length: 501 }, (_, i) => row({ title: `Role ${i}` })) });
    expect(tooMany.status).toBe(400);
    const badLevel = await request(app)
      .post('/api/v1/job-roles/bulk')
      .set(admin())
      .send({ roles: [row({ skills: [{ name: 'Python', category: 'technical', requiredLevel: 9 }] })] });
    expect(badLevel.status).toBe(400);
  });

  it('needs structure.manage', async () => {
    const res = await request(app)
      .post('/api/v1/job-roles/bulk')
      .set(as({ permissions: ['structure.view'] }))
      .send({ roles: [row()] });
    expect(res.status).toBe(403);
  });
});
