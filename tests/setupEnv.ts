import path from 'node:path';
import dotenv from 'dotenv';

// setupFiles runs before any application module is imported, so getEnv() sees
// test-only database, Redis and provider settings.
dotenv.config({ path: path.resolve(__dirname, '..', '.env.test'), override: true });
process.env.NODE_ENV = 'test';
