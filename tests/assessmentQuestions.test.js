import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

vi.mock('../src/lib/prisma.js', () => {
  const model = () => ({
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  });
  return {
    prisma: {
      user: model(),
      assessmentTemplate: model(),
      assessmentQuestion: model(),
      $transaction: vi.fn(),
      $executeRaw: vi.fn(),
      $disconnect: vi.fn(),
    },
  };
});
vi.mock('../src/lib/mailer.js', () => ({ sendMail: vi.fn() }));

const { prisma } = await import('../src/lib/prisma.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/lib/jwt.js');

const app = createApp();
const ADMIN = 'b0000000-0000-4000-8000-000000000001';
const T = 'a1000000-0000-4000-8000-000000000001';
const Q1 = 'a2000000-0000-4000-8000-000000000001';
const Q2 = 'a2000000-0000-4000-8000-000000000002';
const WHEN = new Date('2026-12-13T09:00:00Z');
const BASE = `/api/v1/assessment-templates/${T}/questions`;

function as() {
  const user = {
    id: ADMIN,
    organisationId: null,
    isSuperAdmin: true,
    isActive: true,
    organisation: null,
    role: null,
  };
  prisma.user.findUnique.mockImplementation(async ({ where }) => (where.id === ADMIN ? user : null));
  return { Authorization: `Bearer ${signAccessToken(user)}` };
}

const template = (status = 'DRAFT') => ({ id: T, status, competencies: ['Planning', 'Customer focus'] });

const dbQuestion = (overrides = {}) => ({
  id: Q2,
  templateId: T,
  position: 2,
  title: 'Competing deadlines',
  text: 'Two clients need proposals by Friday. What do you do first?',
  responseType: 'SITUATIONAL_JUDGEMENT',
  competency: 'Planning',
  difficulty: 'INTERMEDIATE',
  rubric: '',
  createdAt: WHEN,
  updatedAt: WHEN,
  options: [
    { id: 'o1', text: 'Agree new dates with both clients', isCorrect: true },
    { id: 'o2', text: 'Work through the weekend', isCorrect: false },
  ],
  ...overrides,
});

const valid = {
  title: 'Competing deadlines',
  text: 'Two clients need proposals by Friday. What do you do first?',
  responseType: 'SITUATIONAL_JUDGEMENT',
  competency: 'planning',
  difficulty: 'INTERMEDIATE',
  options: [
    { text: 'Agree new dates with both clients', isCorrect: true },
    { text: 'Work through the weekend' },
    { text: 'Ask your manager to pick one' },
  ],
};

function mockTemplate(status) {
  prisma.assessmentTemplate.findUnique.mockResolvedValue(template(status));
  prisma.assessmentQuestion.findMany.mockResolvedValue([{ id: Q1 }, { id: Q2 }]);
}

beforeEach(() => vi.resetAllMocks());

describe('POST /questions', () => {
  it('adds a question at the end, marking the correct option', async () => {
    mockTemplate();
    prisma.assessmentQuestion.findFirst.mockResolvedValue({ position: 1 });
    prisma.assessmentQuestion.create.mockResolvedValue(dbQuestion());
    const res = await request(app).post(BASE).set(as()).send(valid);
    expect(res.status).toBe(201);
    const { data } = prisma.assessmentQuestion.create.mock.calls[0][0];
    expect(data).toMatchObject({ templateId: T, position: 2, competency: 'Planning', rubric: '' });
    expect(data.options.create).toEqual([
      { position: 0, text: 'Agree new dates with both clients', isCorrect: true },
      { position: 1, text: 'Work through the weekend', isCorrect: false },
      { position: 2, text: 'Ask your manager to pick one', isCorrect: false },
    ]);
    expect(res.body.question).toMatchObject({ code: 'Q02', number: 2, difficultyLabel: 'Intermediate' });
    expect(res.body.question.options.map((o) => o.label)).toEqual([
      '(correct) Agree new dates with both clients',
      'Work through the weekend',
    ]);
  });

  const invalid = async (body) => {
    mockTemplate();
    const res = await request(app)
      .post(BASE)
      .set(as())
      .send({ ...valid, ...body });
    expect(res.status).toBe(400);
    expect(prisma.assessmentQuestion.create).not.toHaveBeenCalled();
    return JSON.stringify(res.body);
  };

  it('needs at least two options', async () => {
    expect(await invalid({ options: [{ text: 'Only one', isCorrect: true }] })).toContain('at least 2');
  });

  it('needs exactly one correct option', async () => {
    expect(await invalid({ options: [{ text: 'A' }, { text: 'B' }] })).toContain('Select the correct answer');
    const two = [
      { text: 'A', isCorrect: true },
      { text: 'B', isCorrect: true },
    ];
    expect(await invalid({ options: two })).toContain('Only one option');
  });

  it('rejects blank and repeated options', async () => {
    expect(await invalid({ options: [{ text: '  ', isCorrect: true }, { text: 'B' }] })).toContain(
      'Option text is required',
    );
    const repeat = [{ text: 'Call the client', isCorrect: true }, { text: 'call  the CLIENT' }];
    expect(await invalid({ options: repeat })).toContain('Option 2 repeats option 1');
  });

  it('caps the number of options', async () => {
    const many = Array.from({ length: 11 }, (_, i) => ({ text: `Option ${i}`, isCorrect: i === 0 }));
    expect(await invalid({ options: many })).toContain('at most 10');
  });

  it('gives true / false questions exactly two options', async () => {
    expect(await invalid({ responseType: 'TRUE_FALSE' })).toContain('exactly 2 options');
  });

  it("needs one of the template's competencies", async () => {
    mockTemplate();
    const res = await request(app)
      .post(BASE)
      .set(as())
      .send({ ...valid, competency: 'Negotiation' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('UNKNOWN_COMPETENCY');
  });

  it('refuses archived templates', async () => {
    mockTemplate('ARCHIVED');
    const res = await request(app).post(BASE).set(as()).send(valid);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('TEMPLATE_ARCHIVED');
  });
});

describe('GET /questions', () => {
  it('lists questions with codes and the next code', async () => {
    prisma.assessmentTemplate.findUnique.mockResolvedValue(template());
    prisma.assessmentQuestion.findMany.mockResolvedValue([dbQuestion({ id: Q1, position: 1 }), dbQuestion()]);
    const res = await request(app).get(BASE).set(as());
    expect(res.status).toBe(200);
    expect(res.body.questions.map((q) => q.code)).toEqual(['Q01', 'Q02']);
    expect(res.body.nextCode).toBe('Q03');
  });
});

describe('PATCH /questions/:questionId', () => {
  it('replaces the options', async () => {
    mockTemplate();
    prisma.assessmentQuestion.findFirst.mockResolvedValue(dbQuestion());
    prisma.assessmentQuestion.update.mockResolvedValue(dbQuestion());
    const options = [{ text: 'Yes' }, { text: 'No', isCorrect: true }];
    const res = await request(app).patch(`${BASE}/${Q2}`).set(as()).send({ options });
    expect(res.status).toBe(200);
    expect(prisma.assessmentQuestion.update.mock.calls[0][0].data.options).toEqual({
      deleteMany: {},
      create: [
        { position: 0, text: 'Yes', isCorrect: false },
        { position: 1, text: 'No', isCorrect: true },
      ],
    });
  });

  it('keeps true / false at two options when only the type changes', async () => {
    mockTemplate();
    prisma.assessmentQuestion.findFirst.mockResolvedValue(
      dbQuestion({ options: [...dbQuestion().options, { id: 'o3', text: 'Third', isCorrect: false }] }),
    );
    const res = await request(app).patch(`${BASE}/${Q2}`).set(as()).send({ responseType: 'TRUE_FALSE' });
    expect(res.status).toBe(400);
    expect(prisma.assessmentQuestion.update).not.toHaveBeenCalled();
  });

  describe('written questions', () => {
    const invalid = async (body) => {
      mockTemplate();
      const res = await request(app)
        .post(BASE)
        .set(as())
        .send({ ...valid, ...body });
      expect(res.status).toBe(400);
      expect(prisma.assessmentQuestion.create).not.toHaveBeenCalled();
      return JSON.stringify(res.body);
    };
    const written = {
      ...valid,
      responseType: 'WRITTEN',
      options: undefined,
      rubric: 'Names both clients, agrees new dates, and says who is told.',
    };

    it('adds a written question with no options', async () => {
      mockTemplate();
      prisma.assessmentQuestion.findFirst.mockResolvedValue({ position: 1 });
      prisma.assessmentQuestion.create.mockResolvedValue(
        dbQuestion({ responseType: 'WRITTEN', rubric: written.rubric, options: [] }),
      );
      const res = await request(app).post(BASE).set(as()).send(written);
      expect(res.status).toBe(201);
      expect(prisma.assessmentQuestion.create.mock.calls[0][0].data.options.create).toEqual([]);
      expect(res.body.question).toMatchObject({
        responseType: 'WRITTEN',
        responseTypeLabel: 'Written response',
      });
    });

    it('needs a marking guide', async () => {
      expect(await invalid({ ...written, rubric: '' })).toContain('marking guide');
    });

    it('takes no options', async () => {
      expect(await invalid({ ...written, options: valid.options })).toContain('no answer options');
    });

    it('still needs options for other types', async () => {
      expect(await invalid({ options: undefined })).toContain('Add the answer options');
    });

    it('removes the options when a question becomes written', async () => {
      mockTemplate();
      prisma.assessmentQuestion.findFirst.mockResolvedValue(dbQuestion());
      prisma.assessmentQuestion.update.mockResolvedValue(
        dbQuestion({ responseType: 'WRITTEN', options: [] }),
      );
      const res = await request(app)
        .patch(`${BASE}/${Q2}`)
        .set(as())
        .send({ responseType: 'WRITTEN', rubric: written.rubric });
      expect(res.status).toBe(200);
      expect(prisma.assessmentQuestion.update.mock.calls[0][0].data.options).toEqual({ deleteMany: {} });
    });

    it('needs options when a written question becomes multiple choice', async () => {
      mockTemplate();
      prisma.assessmentQuestion.findFirst.mockResolvedValue(
        dbQuestion({ responseType: 'WRITTEN', rubric: written.rubric, options: [] }),
      );
      const res = await request(app)
        .patch(`${BASE}/${Q2}`)
        .set(as())
        .send({ responseType: 'MULTIPLE_CHOICE' });
      expect(res.status).toBe(400);
      expect(prisma.assessmentQuestion.update).not.toHaveBeenCalled();
    });
  });

  it('answers 404 for a question in another template', async () => {
    mockTemplate();
    prisma.assessmentQuestion.findFirst.mockResolvedValue(null);
    expect((await request(app).patch(`${BASE}/${Q2}`).set(as()).send({ title: 'New title' })).status).toBe(
      404,
    );
  });
});

describe('PUT /questions/order', () => {
  it('needs every question exactly once', async () => {
    mockTemplate();
    const res = await request(app)
      .put(`${BASE}/order`)
      .set(as())
      .send({ questionIds: [Q2] });
    expect(res.status).toBe(400);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('saves the new order', async () => {
    mockTemplate();
    prisma.$transaction.mockResolvedValue([]);
    prisma.assessmentQuestion.findMany
      .mockResolvedValueOnce([{ id: Q1 }, { id: Q2 }])
      .mockResolvedValueOnce([dbQuestion(), dbQuestion({ id: Q1, position: 2 })]);
    const res = await request(app)
      .put(`${BASE}/order`)
      .set(as())
      .send({ questionIds: [Q2, Q1] });
    expect(res.status).toBe(200);
    expect(prisma.assessmentQuestion.update.mock.calls.map((c) => c[0])).toEqual([
      { where: { id: Q2 }, data: { position: 1 } },
      { where: { id: Q1 }, data: { position: 2 } },
    ]);
    expect(res.body.questions.map((q) => [q.id, q.code])).toEqual([
      [Q2, 'Q01'],
      [Q1, 'Q02'],
    ]);
  });
});

describe('DELETE /questions/:questionId', () => {
  it('deletes the question', async () => {
    mockTemplate();
    prisma.assessmentQuestion.findFirst.mockResolvedValue(dbQuestion());
    expect((await request(app).delete(`${BASE}/${Q2}`).set(as())).status).toBe(204);
    expect(prisma.assessmentQuestion.delete).toHaveBeenCalledWith({ where: { id: Q2 } });
  });
});
