import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';
import { InterruptedError } from '../src/contracts/interrupted-error.js';
import { ProviderError } from '../src/contracts/provider-error.js';
import type {
  CodingJobHooks,
  CodingPassEnd,
} from '../src/events/coding-job-hooks.js';
import { EventsService } from '../src/events/events.service.js';
import type { Prisma, WebhookEvent } from '../src/generated/prisma/client.js';
import {
  newDeliveryId,
  ScriptedProcessor,
  startApp,
  type TestApp,
} from './app.js';
import { resetDatabase } from './db.js';

// Spec 8, plan T12: the coding worker's loop (WG1, WGW24, WGW27, plan WP1, WP10–WP12, WP32), with a scripted
// processor and scripted hooks: nothing here depends on the workspace job (T13) or on the router.

/** Hooks that record each pass; `interrupted()` answers `holder`; `abort()` stops what `untilAborted()` runs. */
class ScriptedCodingHooks implements CodingJobHooks {
  readonly taken: string[] = [];
  readonly ends: { deliveryId: string; end: CodingPassEnd }[] = [];
  holder: string | null = null;
  aborts = 0;
  private readonly running: ((error: Error) => void)[] = [];

  take(event: WebhookEvent): Promise<boolean> {
    this.taken.push(event.deliveryId);
    return Promise.resolve(true);
  }

  finish(event: WebhookEvent, end: CodingPassEnd): Promise<void> {
    this.ends.push({ deliveryId: event.deliveryId, end });
    return Promise.resolve();
  }

  abort(): void {
    this.aborts++;
    for (const stop of this.running.splice(0))
      stop(new InterruptedError('stopped by the shutdown'));
  }

  interrupted(): Promise<string | null> {
    return Promise.resolve(this.holder);
  }

  /** A running command: it ends only when `abort()` stops it. */
  untilAborted(): Promise<never> {
    return new Promise((_, reject) => this.running.push(reject));
  }

  reset(): void {
    this.taken.length = 0;
    this.ends.length = 0;
    this.holder = null;
    this.aborts = 0;
  }
}

type EventInput = Partial<Prisma.WebhookEventCreateInput>;

const unavailable = () =>
  new ProviderError('GitHub POST … → 503: Unavailable', 'transient', {
    status: 503,
  });

describe('the coding worker (manual drain)', () => {
  let t: TestApp;
  const processor = new ScriptedProcessor();
  const hooks = new ScriptedCodingHooks();

  /** An approval handed to the coding worker (default: due now, not parked). */
  function waiting(data: EventInput = {}) {
    return t.prisma.webhookEvent.create({
      data: {
        deliveryId: newDeliveryId(),
        eventName: 'issue_comment',
        action: 'created',
        payload: { action: 'created' },
        status: 'WAITING_WORKSPACE',
        ...data,
      },
    });
  }
  const row = (id: string) =>
    t.prisma.webhookEvent.findUniqueOrThrow({ where: { id } });
  const makeDue = (id: string) =>
    t.prisma.webhookEvent.update({
      where: { id },
      data: { availableAt: new Date(Date.now() - 1) },
    });
  const ends = () => hooks.ends.map(({ end }) => end);

  beforeAll(async () => {
    t = await startApp({ processor, codingHooks: hooks });
  });
  beforeEach(async () => {
    await resetDatabase(t.prisma);
    processor.reset();
    hooks.reset();
  });
  afterAll(async () => {
    await t.app.close();
  });

  it('oldest received first, a parked approval skipped; each pass an approval’s turn, taken, then finished once', async () => {
    const base = Date.now() - 60_000;
    const parked = await waiting({
      receivedAt: new Date(base),
      parkedAt: new Date(),
    });
    const second = await waiting({ receivedAt: new Date(base + 2_000) });
    const first = await waiting({ receivedAt: new Date(base + 1_000) });

    expect(await t.worker.drainCodingOnce()).toBe(2);

    expect(processor.processed).toEqual([first.deliveryId, second.deliveryId]);
    expect(processor.passes).toEqual([
      { workspaceTurn: true },
      { workspaceTurn: true },
    ]);
    expect(hooks.taken).toEqual([first.deliveryId, second.deliveryId]);
    expect(hooks.ends).toEqual([
      { deliveryId: first.deliveryId, end: { final: true, status: 'DONE' } },
      { deliveryId: second.deliveryId, end: { final: true, status: 'DONE' } },
    ]);
    expect(await row(first.id)).toMatchObject({
      status: 'DONE',
      attempts: 1,
      processedAt: expect.any(Date) as Date,
    });
    expect(await row(parked.id)).toMatchObject({
      status: 'WAITING_WORKSPACE',
      attempts: 0,
    });
    // The normal worker never takes an approval that waits for the workspace.
    expect(await t.worker.drainOnce()).toBe(0);
  });

  it('WP32: an older approval not due yet holds the queue; the younger due one waits for it', async () => {
    const base = Date.now() - 60_000;
    const older = await waiting({
      receivedAt: new Date(base),
      availableAt: new Date(Date.now() + 60_000),
    });
    const younger = await waiting({ receivedAt: new Date(base + 1_000) });

    expect(await t.worker.drainCodingOnce()).toBe(0);
    expect(await row(younger.id)).toMatchObject({
      status: 'WAITING_WORKSPACE',
      attempts: 0,
    });

    await makeDue(older.id);
    expect(await t.worker.drainCodingOnce()).toBe(2);
    expect(processor.processed).toEqual([older.deliveryId, younger.deliveryId]);
  });

  it('IGNORED is final, with its reason', async () => {
    const event = await waiting();
    processor.ignoreNext('run-ended');

    await t.worker.drainCodingOnce();

    expect(await row(event.id)).toMatchObject({
      status: 'IGNORED',
      ignoreReason: 'run-ended',
      attempts: 1,
      processedAt: expect.any(Date) as Date,
    });
    expect(ends()).toEqual([{ final: true, status: 'IGNORED' }]);
  });

  it('WAIT → back in the queue after the delay, the attempt taken back; meanwhile it holds the queue', async () => {
    const event = await waiting({ receivedAt: new Date(Date.now() - 60_000) });
    const younger = await waiting();
    processor.then(() => Promise.resolve({ status: 'WAIT', delayMs: 5_000 }));

    const before = Date.now();
    expect(await t.worker.drainCodingOnce()).toBe(1);

    const r = await row(event.id);
    expect(r).toMatchObject({
      status: 'WAITING_WORKSPACE',
      attempts: 0,
      lastError: null,
      processedAt: null,
    });
    expect(r.availableAt.getTime() - before).toBeGreaterThanOrEqual(5_000);
    expect(r.availableAt.getTime() - before).toBeLessThan(6_000);
    expect(ends()).toEqual([{ final: false }]);
    expect(await row(younger.id)).toMatchObject({ attempts: 0 });
  });

  it('parked by its pass (row 40) → `parked_at` kept by the put-back; the next approval runs', async () => {
    const event = await waiting({ receivedAt: new Date(Date.now() - 60_000) });
    const next = await waiting();
    const events = t.app.get(EventsService);
    processor.then(async (claimed) => {
      await events.park(claimed.id);
      return { status: 'WAITING_WORKSPACE', parked: true };
    });

    expect(await t.worker.drainCodingOnce()).toBe(2);

    expect(await row(event.id)).toMatchObject({
      status: 'WAITING_WORKSPACE',
      attempts: 0,
      parkedAt: expect.any(Date) as Date,
      processedAt: null,
    });
    expect(await row(next.id)).toMatchObject({ status: 'DONE' });
    expect(ends()).toEqual([{ final: false }, { final: true, status: 'DONE' }]);
  });

  it('a hand-off inside a turn is a bug: it fails like an error (back in 5 s), never loops', async () => {
    const event = await waiting();
    processor.then(() => Promise.resolve({ status: 'WAITING_WORKSPACE' }));

    expect(await t.worker.drainCodingOnce()).toBe(1);

    expect(await row(event.id)).toMatchObject({
      status: 'WAITING_WORKSPACE',
      attempts: 1,
      lastError: 'a hand-off inside an approval’s turn',
    });
  });

  it('a temporary error → back after 5 s, then 30 s; the third attempt FAILED, with the failure hook', async () => {
    const event = await waiting();

    processor.failNext(unavailable());
    let before = Date.now();
    await t.worker.drainCodingOnce();
    let r = await row(event.id);
    expect(r).toMatchObject({
      status: 'WAITING_WORKSPACE',
      attempts: 1,
      lastError: 'GitHub POST … → 503: Unavailable',
    });
    expect(r.availableAt.getTime() - before).toBeGreaterThanOrEqual(5_000);
    expect(r.availableAt.getTime() - before).toBeLessThan(6_000);
    expect(await t.worker.drainCodingOnce()).toBe(0); // backing off: not due yet

    await makeDue(event.id);
    processor.failNext(unavailable());
    before = Date.now();
    await t.worker.drainCodingOnce();
    r = await row(event.id);
    expect(r).toMatchObject({ status: 'WAITING_WORKSPACE', attempts: 2 });
    expect(r.availableAt.getTime() - before).toBeGreaterThanOrEqual(30_000);
    expect(r.availableAt.getTime() - before).toBeLessThan(31_000);
    expect(processor.failedCalls).toEqual([]);

    await makeDue(event.id);
    processor.failNext(unavailable());
    await t.worker.drainCodingOnce();
    expect(await row(event.id)).toMatchObject({
      status: 'FAILED',
      attempts: 3,
      processedAt: expect.any(Date) as Date,
    });
    expect(processor.failedCalls).toHaveLength(1);
    expect(processor.failedCalls[0].event).toMatchObject({
      id: event.id,
      status: 'FAILED',
      attempts: 3,
    });
    expect(ends()).toEqual([
      { final: false },
      { final: false },
      { final: true, status: 'FAILED' },
    ]);
  });

  it('an InterruptedError → back now, the attempt taken back, never FAILED (four in a row, then DONE)', async () => {
    const event = await waiting();
    const interrupted = () =>
      Promise.reject(new InterruptedError('npm ci ended by SIGTERM'));
    processor.then(interrupted, interrupted, interrupted, interrupted);

    expect(await t.worker.drainCodingOnce()).toBe(5);

    expect(await row(event.id)).toMatchObject({ status: 'DONE', attempts: 1 });
    expect(processor.failedCalls).toEqual([]);
    expect(ends()).toEqual([
      { final: false },
      { final: false },
      { final: false },
      { final: false },
      { final: true, status: 'DONE' },
    ]);
  });

  describe('the crash reset (WP1)', () => {
    /** Restarts the app on the rows as they are, with hooks whose lease holder is `holder`. */
    async function restartWithHolder(holder: string): Promise<void> {
      const restartHooks = new ScriptedCodingHooks();
      restartHooks.holder = holder;
      const restarted = await startApp({
        keepData: true,
        processor: new ScriptedProcessor(),
        codingHooks: restartHooks,
      });
      await restarted.app.close();
    }

    it('the lease holder, still PROCESSING → back in the coding queue; every other PROCESSING row → PENDING', async () => {
      const holder = await waiting({ status: 'PROCESSING', attempts: 1 });
      const other = await waiting({
        status: 'PROCESSING',
        attempts: 1,
        eventName: 'issues',
        action: 'opened',
      });

      await restartWithHolder(holder.id);

      expect(await row(holder.id)).toMatchObject({
        status: 'WAITING_WORKSPACE',
        attempts: 1,
      });
      expect(await row(other.id)).toMatchObject({
        status: 'PENDING',
        attempts: 1,
      });
    });

    it('a holder already DONE (the crash came after its final status) stays DONE', async () => {
      const holder = await waiting({ status: 'DONE', attempts: 1 });
      const other = await waiting({ status: 'PROCESSING', attempts: 1 });

      await restartWithHolder(holder.id);

      expect(await row(holder.id)).toMatchObject({ status: 'DONE' });
      expect(await row(other.id)).toMatchObject({ status: 'PENDING' });
    });
  });
});

describe('the coding worker (polling loop)', () => {
  let t: TestApp | undefined;

  afterEach(async () => {
    await t?.app.close();
    t = undefined;
  });

  it('a shutdown during a pass: its command stopped, the app closed within a second, the approval back in the queue', async () => {
    const hooks = new ScriptedCodingHooks();
    let started!: () => void;
    const inPass = new Promise<void>((resolve) => (started = resolve));
    const processor = new ScriptedProcessor().then(() => {
      started();
      return hooks.untilAborted();
    });
    t = await startApp({ pollingWorker: true, processor, codingHooks: hooks });
    const app = t;
    const event = await app.prisma.webhookEvent.create({
      data: {
        deliveryId: newDeliveryId(),
        eventName: 'issue_comment',
        action: 'created',
        payload: { action: 'created' },
        status: 'WAITING_WORKSPACE',
      },
    });
    await inPass;

    t = undefined;
    const before = Date.now();
    await app.app.close();

    expect(Date.now() - before).toBeLessThan(1_000);
    expect(hooks.aborts).toBe(1);
    expect(hooks.ends).toEqual([
      { deliveryId: event.deliveryId, end: { final: false } },
    ]);
    const check = await startApp({
      keepData: true,
      processor: new ScriptedProcessor(),
    });
    try {
      expect(
        await check.prisma.webhookEvent.findUniqueOrThrow({
          where: { id: event.id },
        }),
      ).toMatchObject({
        status: 'WAITING_WORKSPACE',
        attempts: 0,
        processedAt: null,
      });
    } finally {
      await check.app.close();
    }
  });
});
