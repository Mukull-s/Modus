import { Prisma, PrismaClient } from '@prisma/client';
import { getEnv } from '../config/env';

const globalForPrisma = globalThis as unknown as { modusPrisma?: PrismaClient };
const env = getEnv();

export const prisma: PrismaClient =
  globalForPrisma.modusPrisma ??
  new PrismaClient({
    log:
      env.NODE_ENV === 'development'
        ? [
            { emit: 'event', level: 'warn' },
            { emit: 'event', level: 'error' },
          ]
        : [{ emit: 'event', level: 'error' }],
  });

if (env.NODE_ENV !== 'production') {
  globalForPrisma.modusPrisma = prisma;
}

export type DbClient = PrismaClient;
export type TxClient = Prisma.TransactionClient;
