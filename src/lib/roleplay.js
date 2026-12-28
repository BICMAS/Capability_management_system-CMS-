import { z } from 'zod';

/**
 * AI role-play transcripts (BE-062): the AI service sends one when a person finishes a role-play
 * question. Kept as sent, and as text for the person who marks it (like a written answer).
 */

const time = z.iso.datetime({ offset: true, error: 'Must be an ISO date and time' });

export const roleplaySubmission = z.strictObject({
  library_item_id: z.uuid({ error: 'library_item_id must be the question id' }),
  item_type: z.literal('ai_roleplay'),
  transcript: z
    .array(
      z.object({
        role: z.string().trim().min(1).max(40),
        text: z.string().max(10_000),
        created_at: time,
      }),
    )
    .min(1, 'The transcript is empty')
    .max(500),
  roleplay_id: z.string().trim().min(1).max(200),
  started_at: time,
  ended_at: time,
  // The AI service's provenance record (model, prompt version...), kept for audit.
  source: z.record(z.string(), z.unknown()),
});

const SPEAKERS = { participant: 'Participant', candidate: 'Participant', user: 'Participant', persona: 'AI' };

/** The transcript as text, one turn per paragraph: "Participant: ..." / "AI: ...". */
export const transcriptText = (transcript) =>
  (transcript ?? [])
    .map((t) => `${SPEAKERS[t.role] ?? t.role.charAt(0).toUpperCase() + t.role.slice(1)}: ${t.text}`)
    .join('\n\n');

/** What BCMS keeps for one role-play: the transcript as sent, with when it arrived. */
export const storedRoleplay = (body, receivedAt) => ({
  roleplayId: body.roleplay_id,
  transcript: body.transcript.map((t) => ({ role: t.role, text: t.text, createdAt: t.created_at })),
  startedAt: body.started_at,
  endedAt: body.ended_at,
  source: body.source,
  receivedAt: receivedAt.toISOString(),
});
