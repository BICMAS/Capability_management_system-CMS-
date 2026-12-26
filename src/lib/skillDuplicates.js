/**
 * Pairs of skills that may be the same skill under two names, for HR to merge or rename. Only
 * names and codes are compared; nothing is changed.
 *
 * Reasons, strongest first:
 *  - same_code: both carry the same external code (ref);
 *  - same_words: the same words, ignoring order, case, punctuation, "&"/"and" and plural "s";
 *  - similar_spelling: almost the same spelling (a typo or a small variation);
 *  - contained: every word of the shorter name is in the longer one, which adds at most two.
 */

const SCORE = { same_code: 1, same_words: 0.95, similar_spelling: 0.85, contained: 0.7 };

const wordsOf = (name) =>
  String(name)
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter((w) => w && w !== 'and')
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));

/** Levenshtein distance, for short names. */
function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

function reasonFor(a, b) {
  if (a.ref && b.ref && a.ref.trim().toLowerCase() === b.ref.trim().toLowerCase()) return 'same_code';
  const wa = wordsOf(a.name);
  const wb = wordsOf(b.name);
  if (wa.length === 0 || wb.length === 0) return null;
  const sa = [...new Set(wa)].sort().join(' ');
  const sb = [...new Set(wb)].sort().join(' ');
  if (sa === sb) return 'same_words';
  const ja = wa.join(' ');
  const jb = wb.join(' ');
  const longest = Math.max(ja.length, jb.length);
  if (longest >= 6 && 1 - distance(ja, jb) / longest >= 0.85) return 'similar_spelling';
  const [short, long] = wa.length <= wb.length ? [new Set(wa), new Set(wb)] : [new Set(wb), new Set(wa)];
  if (long.size - short.size <= 2 && [...short].every((w) => long.has(w))) return 'contained';
  return null;
}

/** Every likely pair among the skills given, strongest first, at most `limit`. */
export function duplicatePairs(skills, limit = 50) {
  const pairs = [];
  for (let i = 0; i < skills.length; i += 1) {
    for (let j = i + 1; j < skills.length; j += 1) {
      const reason = reasonFor(skills[i], skills[j]);
      if (reason) pairs.push({ skills: [skills[i], skills[j]], reason, score: SCORE[reason] });
    }
  }
  return pairs
    .sort((x, y) => y.score - x.score || x.skills[0].name.localeCompare(y.skills[0].name))
    .slice(0, limit);
}
