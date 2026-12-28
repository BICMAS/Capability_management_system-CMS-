import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

vi.mock('../src/lib/prisma.js', () => {
  const model = () => ({
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    update: vi.fn(),
    createMany: vi.fn(),
  });
  return {
    prisma: {
      user: model(),
      employee: model(),
      personalEvidence: model(),
      personalEvidenceFile: model(),
      notification: model(),
      $disconnect: vi.fn(),
    },
  };
});

const { prisma } = await import('../src/lib/prisma.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/lib/jwt.js');
const app = createApp();

const ORG = '22222222-2222-4222-8222-222222222222';
const USER = '11111111-1111-4111-8111-111111111111';
const REPORT_USER = '11111111-1111-4111-8111-111111111112';
const MANAGER = 'c0000000-0000-4000-8000-000000000001';
const REPORT = 'c0000000-0000-4000-8000-000000000002';
const EV = 'e0000000-0000-4000-8000-000000000001';
const FILE = 'f0000000-0000-4000-8000-000000000001';
const WHEN = new Date('2026-12-20T09:00:00Z');
const BASE = `/api/v1/manager/team/members/${REPORT}/evidence`;

function signIn() {
  prisma.user.findUnique.mockResolvedValue({
    id: USER,
    organisationId: ORG,
    isSuperAdmin: false,
    isActive: true,
    organisation: { isActive: true, features: ['assessments'] },
    role: { isSystem: false, permissions: [] },
  });
  return { Authorization: `Bearer ${signAccessToken({ id: USER, organisationId: ORG })}` };
}

const evidenceRow = (o = {}) => ({
  id: EV,
  title: 'Quarterly forecast',
  kind: 'DOCUMENT',
  notes: '',
  workDate: null,
  goal: null,
  skillKey: null,
  skillName: null,
  files: [{ id: FILE, fileName: 'forecast.pdf', mimeType: 'application/pdf', size: 10 }],
  reviewStatus: null,
  reviewNote: null,
  reviewedById: null,
  reviewedByName: null,
  reviewedAt: null,
  createdAt: WHEN,
  ...o,
});

beforeEach(() => {
  vi.resetAllMocks();
  // The manager's own record, then their report (only found when managed by them).
  prisma.employee.findFirst.mockImplementation(async ({ where }) => {
    if (where.userId === USER) return { id: MANAGER, fullName: 'Dana Okafor', department: null };
    if (where.id === REPORT && where.managerId === MANAGER) return { id: REPORT, fullName: 'Casey Lee' };
    return null;
  });
  prisma.employee.findUnique.mockResolvedValue({ userId: REPORT_USER });
  prisma.notification.createMany.mockResolvedValue({ count: 1 });
});

describe("a line manager reviewing a report's evidence", () => {
  it("lists the report's evidence, with files the manager can open", async () => {
    prisma.personalEvidence.findMany.mockResolvedValue([evidenceRow()]);
    const res = await request(app).get(`${BASE}?status=unreviewed`).set(signIn());
    expect(res.status).toBe(200);
    expect(prisma.personalEvidence.findMany.mock.calls[0][0].where).toEqual({
      employeeId: REPORT,
      reviewStatus: null,
    });
    expect(res.body.evidence[0]).toMatchObject({ id: EV, review: null });
    expect(res.body.evidence[0].files[0].url).toBe(`${BASE}/${EV}/files/${FILE}`);
  });

  it('accepts evidence and tells the report', async () => {
    prisma.personalEvidence.findFirst.mockResolvedValue({ id: EV, title: 'Quarterly forecast' });
    prisma.personalEvidence.update.mockResolvedValue(
      evidenceRow({
        reviewStatus: 'accepted',
        reviewedById: USER,
        reviewedByName: 'Dana Okafor',
        reviewedAt: WHEN,
      }),
    );
    const res = await request(app).post(`${BASE}/${EV}/review`).set(signIn()).send({ status: 'accepted' });
    expect(res.status).toBe(200);
    expect(prisma.personalEvidence.update.mock.calls[0][0].data).toMatchObject({
      reviewStatus: 'accepted',
      reviewNote: null,
      reviewedById: USER,
      reviewedByName: 'Dana Okafor',
    });
    expect(res.body.evidence.review).toEqual({
      status: 'accepted',
      note: null,
      reviewer: { id: USER, name: 'Dana Okafor' },
      at: WHEN.toISOString(),
    });
    expect(prisma.notification.createMany.mock.calls[0][0].data[0]).toMatchObject({
      userId: REPORT_USER,
      kind: 'evidence_accepted',
      link: '/growth',
    });
  });

  it('needs a note to ask for more', async () => {
    const res = await request(app).post(`${BASE}/${EV}/review`).set(signIn()).send({ status: 'needs_more' });
    expect(res.status).toBe(400);
    expect(prisma.personalEvidence.update).not.toHaveBeenCalled();
  });

  it("is only for the manager's own reports", async () => {
    const other = 'c0000000-0000-4000-8000-000000000003';
    const res = await request(app)
      .post(`/api/v1/manager/team/members/${other}/evidence/${EV}/review`)
      .set(signIn())
      .send({ status: 'accepted' });
    expect(res.status).toBe(404);
    expect(prisma.personalEvidence.update).not.toHaveBeenCalled();
  });

  it("refuses evidence that isn't the report's", async () => {
    prisma.personalEvidence.findFirst.mockResolvedValue(null);
    const res = await request(app).post(`${BASE}/${EV}/review`).set(signIn()).send({ status: 'accepted' });
    expect(res.status).toBe(404);
  });

  it('opens a file from the evidence', async () => {
    prisma.personalEvidenceFile.findFirst.mockResolvedValue({
      fileName: 'forecast.pdf',
      mimeType: 'application/pdf',
      data: Buffer.from('%PDF'),
    });
    const res = await request(app).get(`${BASE}/${EV}/files/${FILE}`).set(signIn());
    expect(res.status).toBe(200);
    expect(prisma.personalEvidenceFile.findFirst.mock.calls[0][0].where).toEqual({
      id: FILE,
      evidenceId: EV,
      evidence: { employeeId: REPORT },
    });
  });
});
