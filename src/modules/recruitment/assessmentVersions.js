import { prisma } from '../../lib/prisma.js';
import { actorName } from './common.js';

// Organisation assessment versions. Each approval saves what the assessment was, so a candidate or
// employee is always shown and scored against the exact version they were given, even while HR
// revises it or after it changes.

const questionSelect = {
  id: true,
  position: true,
  title: true,
  text: true,
  responseType: true,
  competency: true,
  difficulty: true,
  rubric: true,
  scenarioId: true,
  origin: true,
  options: { select: { id: true, text: true, isCorrect: true }, orderBy: { position: 'asc' } },
};

/** An assessment can be given while it, or an earlier version of it, is approved (not retired). */
export const usable = (a) => a.status === 'approved' || (a.version > 0 && a.status !== 'retired');

/** The pass mark in force: the latest approved version's, or the live one before versions were kept. */
export const passMarkOf = (a) => (a ? (a.version > 0 ? a.approvedPassMark : a.passMark) : undefined);

/** The version to record on a new candidate or employee attempt (null before the first snapshot). */
export const versionToGive = (a) => (a.version > 0 ? a.version : null);

async function liveQuestions(assessmentId) {
  return prisma.orgAssessmentQuestion.findMany({
    where: { assessmentId },
    select: questionSelect,
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
  });
}

async function snapshotOf(assessmentId) {
  const [a, questions] = await Promise.all([
    prisma.orgAssessment.findUnique({
      where: { id: assessmentId },
      select: {
        name: true,
        purpose: true,
        assessmentType: true,
        roleFamily: true,
        targetProficiency: true,
        durationMinutes: true,
        competencies: true,
        passMark: true,
      },
    }),
    liveQuestions(assessmentId),
  ]);
  return { ...a, questions };
}

/** Saves the assessment as it is now as the given version. */
export async function saveVersion(auth, assessmentId, version) {
  await prisma.orgAssessmentVersion.create({
    data: {
      assessmentId,
      version,
      snapshot: await snapshotOf(assessmentId),
      approvedById: auth.userId,
      approvedByName: await actorName(auth.userId),
    },
  });
}

/**
 * Before an approved assessment from before versions were kept is revised: saves it as version 1
 * and pins everyone already given it to that version, so the revision cannot change their questions.
 */
export async function pinBeforeRevising(auth, a) {
  if (a.version > 0) return a.version;
  await saveVersion(auth, a.id, 1);
  await prisma.$transaction([
    prisma.orgAssessment.update({
      where: { id: a.id },
      data: { version: 1, approvedPassMark: a.passMark },
      select: { id: true },
    }),
    prisma.candidateAssessment.updateMany({
      where: { assessmentId: a.id, assessmentVersion: null },
      data: { assessmentVersion: 1 },
    }),
    prisma.talentAssessment.updateMany({
      where: { orgAssessmentId: a.id, orgAssessmentVersion: null },
      data: { orgAssessmentVersion: 1 },
    }),
  ]);
  return 1;
}

/** The saved versions of these (assessmentId, version) pairs, keyed `${assessmentId}:${version}`. */
export async function snapshots(pairs) {
  const wanted = pairs.filter((p) => p.version);
  if (!wanted.length) return new Map();
  const rows = await prisma.orgAssessmentVersion.findMany({
    where: { OR: wanted.map((p) => ({ assessmentId: p.assessmentId, version: p.version })) },
    select: { assessmentId: true, version: true, snapshot: true },
  });
  return new Map(rows.map((r) => [`${r.assessmentId}:${r.version}`, r.snapshot]));
}

/** The assessment as given: its saved version, or the live assessment when no version was recorded. */
export async function asGiven(assessmentId, version) {
  if (version) {
    const row = await prisma.orgAssessmentVersion.findUnique({
      where: { assessmentId_version: { assessmentId, version } },
      select: { snapshot: true },
    });
    if (row) return row.snapshot;
  }
  return snapshotOf(assessmentId);
}
