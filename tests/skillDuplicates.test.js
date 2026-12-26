import { describe, it, expect } from 'vitest';

import { duplicatePairs } from '../src/lib/skillDuplicates.js';

let n = 0;
const skill = (name, ref = null) => ({ id: `s${(n += 1)}`, name, ref });
const reasonOf = (a, b) => duplicatePairs([skill(a), skill(b)])[0]?.reason ?? null;

describe('likely duplicate skills', () => {
  it('finds the same words in another order, case, punctuation or plural', () => {
    expect(reasonOf('Sales & Marketing', 'marketing and sales')).toBe('same_words');
    expect(reasonOf('Data-Analysis', 'Data analysis')).toBe('same_words');
    expect(reasonOf('Communication', 'Communications')).toBe('same_words');
  });

  it('finds near-identical spelling', () => {
    expect(reasonOf('Stakeholder Managment', 'Stakeholder Management')).toBe('similar_spelling');
  });

  it('finds a name inside another that adds a word or two', () => {
    expect(reasonOf('Cloud', 'Cloud Architecture')).toBe('contained');
    expect(reasonOf('Project Management', 'Management of Projects')).toBe('contained');
    expect(reasonOf('Cloud', 'Cloud platform security and cost governance')).toBeNull();
  });

  it('finds two skills with the same code, whatever their names', () => {
    expect(duplicatePairs([skill('Information security', 'SCTY'), skill('Cyber', ' scty ')])[0].reason).toBe(
      'same_code',
    );
  });

  it('leaves different skills alone', () => {
    expect(reasonOf('Python', 'Java')).toBeNull();
    expect(reasonOf('Go', 'Git')).toBeNull();
    expect(reasonOf('Negotiation', 'Navigation')).toBeNull();
  });

  it('lists the strongest pairs first, up to the limit', () => {
    const pairs = duplicatePairs(
      [skill('Cloud'), skill('Cloud Architecture'), skill('Sales & Marketing'), skill('Marketing and Sales')],
      1,
    );
    expect(pairs).toHaveLength(1);
    expect(pairs[0]).toMatchObject({ reason: 'same_words', score: 0.95 });
  });
});
