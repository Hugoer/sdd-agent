import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../src/config/env.schema.js';
import type { WebhookEventStatus } from '../src/generated/prisma/client.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { WorkspaceLeaseService } from '../src/workspace/workspace-lease.service.js';
import { resetDatabase } from './db.js';
import { testEnv } from './test-env.js';

// Spec 8, plan T8 (built for the smoke; the coding worker's hooks use it from T13): WGW3's lease, WP15's "free".
describe('the workspace lease (WGW3, WP15)', () => {
  const config = (seconds: number) =>
    new ConfigService<Env, true>({
      DATABASE_URL: testEnv.DATABASE_URL,
      WORKSPACE_LEASE_SECONDS: seconds,
    });
  let prisma: PrismaService;
  let lease: WorkspaceLeaseService;

  beforeAll(async () => {
    prisma = new PrismaService(config(300));
    await prisma.$connect();
    lease = new WorkspaceLeaseService(prisma, config(300));
  });
  beforeEach(() => resetDatabase(prisma));
  afterAll(() => prisma.$disconnect());

  const event = async (status: WebhookEventStatus) =>
    (
      await prisma.webhookEvent.create({
        data: {
          deliveryId: randomUUID(),
          eventName: 'issue_comment',
          payload: {},
          status,
        },
      })
    ).id;
  const row = () => prisma.workspace.findUnique({ where: { id: 'coding' } });
  const holder = (eventId: string) => ({ eventId, taskId: null });

  it('makes its one row at the first claim (none is seeded)', async () => {
    const id = await event('PROCESSING');
    expect(await row()).toBeNull();

    expect(await lease.claim(holder(id))).toBe(true);

    const taken = await row();
    expect(taken).toMatchObject({ holderEventId: id, holderTaskId: null });
    const seconds =
      (taken!.expiresAt!.getTime() - taken!.takenAt!.getTime()) / 1000;
    expect(seconds).toBeCloseTo(300, 0);
  });

  it('refuses while a live job holds it: its event PROCESSING, not expired', async () => {
    const first = await event('PROCESSING');
    const second = await event('PROCESSING');
    await lease.claim(holder(first));

    expect(await lease.claim(holder(second))).toBe(false);
    expect(await row()).toMatchObject({ holderEventId: first });
  });

  it('lets the same holder claim again (a retried pass)', async () => {
    const id = await event('PROCESSING');
    await lease.claim(holder(id));
    expect(await lease.claim(holder(id))).toBe(true);
  });

  it.each<WebhookEventStatus>([
    'WAITING_WORKSPACE',
    'PENDING',
    'DONE',
    'FAILED',
  ])(
    'is free when its holder event is %s (after a kill -9 the reset moved it)',
    async (status) => {
      const first = await event('PROCESSING');
      const second = await event('PROCESSING');
      await lease.claim(holder(first));
      await prisma.webhookEvent.update({
        where: { id: first },
        data: { status },
      });

      expect(await lease.claim(holder(second))).toBe(true);
      expect(await row()).toMatchObject({ holderEventId: second });
    },
  );

  it('is free once expired', async () => {
    const first = await event('PROCESSING');
    const second = await event('PROCESSING');
    await lease.claim(holder(first));
    await prisma.workspace.update({
      where: { id: 'coding' },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    expect(await lease.claim(holder(second))).toBe(true);
  });

  it("holds against a job while the smoke has it: its holder isn't an event, so it is free only once expired", async () => {
    const smoke = randomUUID();
    const job = await event('PROCESSING');
    await lease.claim(holder(smoke));

    expect(await lease.claim(holder(job))).toBe(false);
    await prisma.workspace.update({
      where: { id: 'coding' },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(await lease.claim(holder(job))).toBe(true);
  });

  it('renews and releases only for its holder', async () => {
    const first = await event('PROCESSING');
    const other = randomUUID();
    await lease.claim(holder(first));

    expect(await lease.renew(other)).toBe(false);
    await lease.release(other);
    expect(await row()).toMatchObject({ holderEventId: first });

    expect(await lease.renew(first)).toBe(true);
    await lease.release(first);
    expect(await row()).toMatchObject({
      holderEventId: null,
      holderTaskId: null,
      takenAt: null,
      expiresAt: null,
    });
  });

  it('hold() renews every third of the lease while held; release() frees it', async () => {
    const short = new WorkspaceLeaseService(prisma, config(3));
    const id = await event('PROCESSING');
    const held = await short.hold(holder(id));
    expect(held).not.toBeNull();
    const first = (await row())!.expiresAt!.getTime();

    await new Promise((resolve) => setTimeout(resolve, 1_300));
    expect((await row())!.expiresAt!.getTime()).toBeGreaterThan(first);

    await held!.release();
    expect(await row()).toMatchObject({ holderEventId: null });
    expect(await short.hold(holder(await event('PROCESSING')))).not.toBeNull();
  });

  it('hold() is null while a live job holds it', async () => {
    await lease.claim(holder(await event('PROCESSING')));
    expect(await lease.hold(holder(randomUUID()))).toBeNull();
  });
});
