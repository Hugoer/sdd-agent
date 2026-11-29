import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { CodingJobHooks } from './coding-job-hooks.js';
import type { EventProcessor } from './event-processor.js';
import { EventsWorker } from './events.worker.js';

const done: EventProcessor = {
  process: () => Promise.resolve({ status: 'DONE' }),
  failed: () => Promise.resolve(),
};

/** A worker on a stub database that has no due event. */
function workerWithStubDb() {
  const prisma = {
    webhookEvent: {
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      findFirst: vi.fn().mockResolvedValue(null),
    },
  };
  const worker = new EventsWorker(prisma as unknown as PrismaService);
  return { worker, prisma };
}

describe('EventsWorker.registerProcessor (spec 2, AW5)', () => {
  let started: EventsWorker | undefined;
  afterEach(async () => {
    await started?.onModuleDestroy();
    started = undefined;
  });

  it('no registered processor → the app does not start, and the error says why', async () => {
    const { worker, prisma } = workerWithStubDb();

    await expect(worker.onApplicationBootstrap()).rejects.toThrow(
      /no event processor registered.*registerProcessor\(\)/,
    );
    expect(prisma.webhookEvent.updateMany).not.toHaveBeenCalled();
  });

  it('a second registration is refused; the first one stays', async () => {
    const { worker } = workerWithStubDb();
    worker.registerProcessor(done);

    expect(() => worker.registerProcessor(done)).toThrow(
      /already registered.*exactly one/,
    );
    started = worker;
    await expect(worker.onApplicationBootstrap()).resolves.toBeUndefined();
  });

  it('with one registered processor it starts: crash reset first', async () => {
    const { worker, prisma } = workerWithStubDb();
    worker.registerProcessor(done);

    started = worker;
    await worker.onApplicationBootstrap();

    expect(prisma.webhookEvent.updateMany).toHaveBeenCalledWith({
      where: { status: 'PROCESSING' },
      data: { status: 'PENDING' },
    });
  });
});

describe('EventsWorker startup log (spec 5 matrix "Startup")', () => {
  afterEach(() => vi.restoreAllMocks());

  it('names the registered processor', async () => {
    const log = vi
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    class WorkflowEventProcessor implements EventProcessor {
      process = () => Promise.resolve({ status: 'DONE' as const });
      failed = () => Promise.resolve();
    }
    const { worker } = workerWithStubDb();
    worker.registerProcessor(new WorkflowEventProcessor());

    await worker.onApplicationBootstrap();
    await worker.onModuleDestroy();

    expect(log).toHaveBeenCalledWith('event processor: WorkflowEventProcessor');
  });
});

describe('EventsWorker recovery hook (spec 13 BFW10, plan FP13, FP23)', () => {
  afterEach(() => vi.restoreAllMocks());

  /** A stub database that records the order of the reset and the claims; no event is due. */
  function recording(order: string[]) {
    const prisma = {
      webhookEvent: {
        updateMany: vi.fn(() => {
          order.push('reset');
          return Promise.resolve({ count: 0 });
        }),
        findFirst: vi.fn(() => {
          order.push('claim');
          return Promise.resolve(null);
        }),
      },
    };
    return new EventsWorker(prisma as unknown as PrismaService);
  }

  it('reset → (bootstrap returns) → first tick → the hook → the first claim; the hook once, not on later ticks', async () => {
    vi.useFakeTimers();
    const order: string[] = [];
    const worker = recording(order);
    let release!: () => void;
    worker.registerProcessor({
      ...done,
      recover: () => {
        order.push('recover');
        return new Promise<void>((resolve) => (release = resolve));
      },
    });

    await worker.onApplicationBootstrap();
    order.push('bootstrap returned');
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(['reset', 'bootstrap returned', 'recover']);

    release();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.advanceTimersByTimeAsync(1_000);
    await worker.onModuleDestroy();
    vi.useRealTimers();

    expect(order.filter((step) => step === 'recover')).toHaveLength(1);
    expect(order.slice(0, 4)).toEqual([
      'reset',
      'bootstrap returned',
      'recover',
      'claim',
    ]);
    expect(order.filter((step) => step === 'claim').length).toBeGreaterThan(1);
  });

  it('a processor without recover starts as before', async () => {
    vi.useFakeTimers();
    const order: string[] = [];
    const worker = recording(order);
    worker.registerProcessor(done);

    await worker.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(0);
    await worker.onModuleDestroy();
    vi.useRealTimers();

    expect(order).toEqual(['reset', 'claim']);
  });

  it('a throwing hook → one error line, and the worker still claims', async () => {
    vi.useFakeTimers();
    const error = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const order: string[] = [];
    const worker = recording(order);
    worker.registerProcessor({
      ...done,
      recover: () => Promise.reject(new Error('GitHub down')),
    });

    await worker.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(0);
    await worker.onModuleDestroy();
    vi.useRealTimers();

    expect(error.mock.calls.map(([line]) => String(line))).toEqual([
      'recovery hook failed, the worker starts anyway: GitHub down',
    ]);
    expect(order).toEqual(['reset', 'claim']);
  });
});

describe('EventsWorker: the coding worker (spec 8, plan T12, WP10, WP11)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Hooks that record their calls; `take` answers `taken`. */
  function hooks(order: string[], taken = true): CodingJobHooks {
    return {
      take: () => {
        order.push('take');
        return Promise.resolve(taken);
      },
      finish: () => {
        order.push('finish');
        return Promise.resolve();
      },
      abort: () => order.push('abort'),
      interrupted: () => {
        order.push('interrupted');
        return Promise.resolve(null);
      },
    };
  }

  /** A stub database: each claim's queue in the order log, no due event unless `head` is given. */
  function database(
    order: string[],
    head: { id: string; availableAt: Date } | null = null,
  ) {
    return {
      webhookEvent: {
        updateMany: vi.fn((args: { where: { status?: string } }) => {
          order.push(`update ${args.where.status ?? ''}`);
          return Promise.resolve({ count: head ? 1 : 0 });
        }),
        findFirst: vi.fn((args: { where: { status: string } }) => {
          order.push(`claim ${args.where.status}`);
          return Promise.resolve(
            args.where.status === 'WAITING_WORKSPACE' ? head : null,
          );
        }),
        findUniqueOrThrow: vi.fn(() =>
          Promise.resolve({ id: head?.id, attempts: 1, deliveryId: 'd' }),
        ),
        update: vi.fn(() => Promise.resolve({})),
      },
    };
  }

  it('the crash reset, then the recovery hook, then both loops’ first claims', async () => {
    vi.useFakeTimers();
    const order: string[] = [];
    const worker = new EventsWorker(
      database(order) as unknown as PrismaService,
    );
    worker.registerProcessor({
      ...done,
      recover: () => {
        order.push('recover');
        return Promise.resolve();
      },
    });
    worker.registerCodingHooks(hooks(order));

    await worker.onApplicationBootstrap();
    order.push('bootstrap returned');
    await vi.advanceTimersByTimeAsync(0);
    await worker.onModuleDestroy();

    expect(order.slice(0, 4)).toEqual([
      'interrupted',
      'update PROCESSING',
      'bootstrap returned',
      'recover',
    ]);
    expect(order.filter((step) => step === 'recover')).toHaveLength(1);
    expect(order.slice(4)).toEqual(
      expect.arrayContaining(['claim PENDING', 'claim WAITING_WORKSPACE']),
    );
    expect(order).toContain('abort');
  });

  it('no hooks → no coding claim, and the startup line says so', async () => {
    vi.useFakeTimers();
    const log = vi
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    const order: string[] = [];
    const worker = new EventsWorker(
      database(order) as unknown as PrismaService,
    );
    worker.registerProcessor(done);

    await worker.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1_000);
    await worker.onModuleDestroy();

    expect(log).toHaveBeenCalledWith('coding worker: none registered');
    expect(order).not.toContain('claim WAITING_WORKSPACE');
    expect(await worker.drainCodingOnce()).toBe(0);
  });

  it('a second registration of the hooks is refused', () => {
    const worker = new EventsWorker(database([]) as unknown as PrismaService);
    worker.registerCodingHooks(hooks([]));
    expect(() => worker.registerCodingHooks(hooks([]))).toThrow(
      /already registered.*exactly one/,
    );
  });

  it('a refused take → the event back unchanged (the attempt taken back) and the drain ends', async () => {
    const order: string[] = [];
    const prisma = database(order, {
      id: 'e-1',
      availableAt: new Date(Date.now() - 1_000),
    });
    const worker = new EventsWorker(prisma as unknown as PrismaService);
    worker.registerProcessor(done);
    worker.registerCodingHooks(hooks(order, false));

    expect(await worker.drainCodingOnce()).toBe(0);

    expect(order).toEqual([
      'claim WAITING_WORKSPACE',
      'update WAITING_WORKSPACE',
      'take',
    ]);
    expect(prisma.webhookEvent.update).toHaveBeenCalledExactlyOnceWith({
      where: { id: 'e-1' },
      data: { status: 'WAITING_WORKSPACE', attempts: { decrement: 1 } },
    });
  });

  it('the head of the queue not due yet → nothing is taken (it keeps its place, WP32)', async () => {
    const order: string[] = [];
    const worker = new EventsWorker(
      database(order, {
        id: 'e-1',
        availableAt: new Date(Date.now() + 5_000),
      }) as unknown as PrismaService,
    );
    worker.registerProcessor(done);
    worker.registerCodingHooks(hooks(order));

    expect(await worker.drainCodingOnce()).toBe(0);
    expect(order).toEqual(['claim WAITING_WORKSPACE']);
  });
});
