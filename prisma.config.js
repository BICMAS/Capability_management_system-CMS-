import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    // Read directly (not with Prisma's env() helper, which throws when the variable is unset) so
    // `prisma generate` works during `npm install` on build servers that have no DATABASE_URL.
    // Commands that talk to the database (migrate, studio) still fail clearly without it.
    url: process.env.DATABASE_URL,
  },
});
