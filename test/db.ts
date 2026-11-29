import type { PrismaService } from '../src/prisma/prisma.service.js';
import { resetGitFixture } from './git-fixture.js';
import { TEST_DATABASE_NAME } from './test-env.js';

/**
 * Empties the tables, refusing to run against anything but the test database. Spec 8 (plan WP23): and puts the
 * git fixture back as `global-setup` left it.
 */
export async function resetDatabase(prisma: PrismaService): Promise<void> {
  const [{ db }] = await prisma.$queryRaw<
    { db: string }[]
  >`SELECT current_database() AS db`;
  if (db !== TEST_DATABASE_NAME) {
    throw new Error(`refusing to reset database "${db}"`);
  }
  await prisma.$executeRaw`TRUNCATE webhook_events, execution_logs, tasks, runs, grill_sessions, grill_evaluations, grill_rounds, grill_answers, context_loads, task_documents, document_actions, workspace, workspace_jobs`;
  resetGitFixture();
}
