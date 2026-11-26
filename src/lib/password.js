import bcrypt from 'bcryptjs';

const SALT_ROUNDS = 12;

export function hashPassword(plain) {
  return bcrypt.hash(plain, SALT_ROUNDS);
}

export function verifyPassword(plain, hash) {
  return bcrypt.compare(plain, hash);
}

// A real bcrypt hash of a random value. Used when the email does not exist so the
// response takes the same time either way and does not reveal which emails are registered.
export const DUMMY_PASSWORD_HASH = bcrypt.hashSync('bicmas-timing-equaliser', SALT_ROUNDS);
