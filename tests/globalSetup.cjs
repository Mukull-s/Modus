/**
 * Jest global setup. Runs once in its own process before the test suites.
 * It applies the real Prisma migrations to the dedicated test database so
 * integration tests never touch the development database.
 */
const { execSync } = require('node:child_process');
const path = require('node:path');
const dotenv = require('dotenv');

module.exports = async function globalSetup() {
  dotenv.config({ path: path.resolve(__dirname, '..', '.env.test'), override: true });
  const databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('TEST_DATABASE_URL is required for integration tests');

  execSync('npx prisma migrate deploy', {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: 'inherit',
  });
};
