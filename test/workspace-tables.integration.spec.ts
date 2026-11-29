import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { offlineProviders } from './app.js';
import { resetDatabase } from './db.js';

// Spec 8, plan T3: the migration's new status, column and tables, before any code writes them.
describe('spec 8 tables', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    const moduleRef = await offlineProviders(
      Test.createTestingModule({ imports: [AppModule] }),
    ).compile();
    app = await moduleRef.createNestApplication().init();
    prisma = app.get(PrismaService);
  });

  beforeEach(() => resetDatabase(prisma));

  afterAll(async () => {
    await app.close();
  });

  it('stores an event WAITING_WORKSPACE, parked or not (WP3)', async () => {
    const parkedAt = new Date('2026-11-29T10:00:00Z');
    await prisma.webhookEvent.create({
      data: {
        deliveryId: 'waiting-1',
        eventName: 'issue_comment',
        payload: {},
        status: 'WAITING_WORKSPACE',
      },
    });
    await prisma.webhookEvent.create({
      data: {
        deliveryId: 'parked-1',
        eventName: 'issue_comment',
        payload: {},
        status: 'WAITING_WORKSPACE',
        parkedAt,
      },
    });

    const rows = await prisma.webhookEvent.findMany({
      where: { status: 'WAITING_WORKSPACE' },
      orderBy: { deliveryId: 'asc' },
      select: { deliveryId: true, status: true, parkedAt: true },
    });
    expect(rows).toEqual([
      { deliveryId: 'parked-1', status: 'WAITING_WORKSPACE', parkedAt },
      { deliveryId: 'waiting-1', status: 'WAITING_WORKSPACE', parkedAt: null },
    ]);
  });

  it('has no workspace row until a claim makes one (WP15)', async () => {
    expect(await prisma.workspace.count()).toBe(0);
    await prisma.workspace.create({ data: { id: 'coding' } });
    expect(
      await prisma.workspace.findUniqueOrThrow({ where: { id: 'coding' } }),
    ).toEqual({
      id: 'coding',
      holderEventId: null,
      holderTaskId: null,
      takenAt: null,
      expiresAt: null,
    });
  });

  it('gives a job row its defaults and ties it to the issue and the run', async () => {
    const task = await prisma.task.create({
      data: {
        platform: 'GITHUB',
        platformId: '1042',
        externalRef: 'test-owner/test-repo#42',
      },
    });
    const run = await prisma.run.create({
      data: {
        taskId: task.id,
        number: 2,
        lane: 'code-only',
        grillSkip: false,
        startEventId: '00000000-0000-4000-8000-000000000001',
        startEventReceivedAt: new Date(),
      },
    });
    const before = new Date();

    const job = await prisma.workspaceJob.create({
      data: {
        taskId: task.id,
        runId: run.id,
        eventId: '00000000-0000-4000-8000-000000000002',
        folder: '42-run-2',
      },
    });

    expect(job.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(job.createdAt.getTime()).toBeGreaterThanOrEqual(
      before.getTime() - 1000,
    );
    expect(job).toMatchObject({
      folder: '42-run-2',
      envFile: false,
      queuedAt: null,
      waitedForRunId: null,
      waitedFor: null,
      ahead: null,
      queuedBody: null,
      queuedPostState: null,
      queuedCommentId: null,
      startedAt: null,
      baseBranch: null,
      baseCommit: null,
      fetchMs: null,
      worktreeMs: null,
      setupMs: null,
      setupCommand: null,
      setupExitCode: null,
      setupOutput: null,
      endedAt: null,
      outcome: null,
      cause: null,
      worktree: null,
    });
    await expect(
      prisma.workspaceJob.create({
        data: {
          taskId: '00000000-0000-4000-8000-0000000000ff',
          runId: run.id,
          eventId: '00000000-0000-4000-8000-000000000003',
          folder: '42-run-2',
        },
      }),
    ).rejects.toThrow();
  });
});
