import { randomInt } from 'node:crypto';

/**
 * Avatar initials for an organisation name: first letters of up to three words, or the first
 * three letters of a one-word name. CamelCase counts as separate words.
 *   "Global Enterprise Corp" -> "GEC", "TechHub Solutions" -> "THS", "Feeleep" -> "FEE"
 */
export function initials(name) {
  const words = String(name)
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  if (words.length === 0) return '';
  if (words.length === 1) return words[0].slice(0, 3).toUpperCase();
  return words
    .slice(0, 3)
    .map((w) => w[0])
    .join('')
    .toUpperCase();
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/**
 * A new tenant reference ID: <initials>-<4 digits>-<letter><1-2 digits>, e.g. "FEE-8831-N31".
 * Not guaranteed unique on its own; see uniqueReference in the organisations service.
 * (The migration that added the column backfills existing rows in the same format.)
 */
export function generateReference(name) {
  const prefix = initials(name).replace(/[^A-Z0-9]/g, '') || 'ORG';
  const digits = String(randomInt(10_000)).padStart(4, '0');
  return `${prefix}-${digits}-${LETTERS[randomInt(26)]}${randomInt(100)}`;
}
