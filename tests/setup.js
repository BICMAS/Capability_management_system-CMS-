// Runs before env.js is imported. Tests use DATABASE_URL from .env (the Railway database).
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET ??= 'test-secret-that-is-at-least-32-characters-long';
