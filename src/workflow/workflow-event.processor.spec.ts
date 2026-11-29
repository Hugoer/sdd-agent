import { describe, expect, it, vi } from 'vitest';
import {
  issuesOpened,
  storedEvent,
} from '../../test/fixtures/github/payloads.js';
import { ProviderError } from '../contracts/provider-error.js';
import type { EventsWorker } from '../events/events.worker.js';
import type { IntakeResult, IntakeService } from '../intake/intake.service.js';
import type { RouterService } from './router.service.js';
import type { StartupSweepService } from './startup-sweep.service.js';
import { WorkflowEventProcessor } from './workflow-event.processor.js';

function setup(
  result: () => Promise<IntakeResult>,
  reread: () => IntakeResult = () => {
    throw new Error('reread: not on this pass');
  },
) {
  const intake = { intake: vi.fn(result), reread: vi.fn(reread) };
  const router = {
    route: vi.fn(() => Promise.resolve({ status: 'DONE' as const })),
    endOutsideRouter: vi.fn(() => Promise.resolve()),
  };
  const worker = { registerProcessor: vi.fn() };
  const sweep = { sweep: vi.fn(() => Promise.resolve()) };
  const processor = new WorkflowEventProcessor(
    intake as unknown as IntakeService,
    router as unknown as RouterService,
    worker as unknown as EventsWorker,
    sweep as unknown as StartupSweepService,
  );
  return { intake, router, worker, sweep, processor };
}

describe('WorkflowEventProcessor (spec 5: intake, then the router)', () => {
  it('registers itself with the worker on module init', () => {
    const { worker, processor } = setup(() =>
      Promise.resolve({ outcome: 'ignored', reason: 'ping' }),
    );

    processor.onModuleInit();

    expect(worker.registerProcessor).toHaveBeenCalledExactlyOnceWith(processor);
  });

  it('recover() runs the startup sweep (spec 13 BFW10)', async () => {
    const { sweep, processor } = setup(() =>
      Promise.resolve({ outcome: 'ignored', reason: 'ping' }),
    );

    await processor.recover();

    expect(sweep.sweep).toHaveBeenCalledTimes(1);
  });

  it('ignored by intake → IGNORED with its reason; the router is not called', async () => {
    const { router, processor } = setup(() =>
      Promise.resolve({ outcome: 'ignored', reason: 'unauthorized' }),
    );

    await expect(
      processor.process(storedEvent(issuesOpened())),
    ).resolves.toEqual({ status: 'IGNORED', reason: 'unauthorized' });
    expect(router.route).not.toHaveBeenCalled();
  });

  it("accepted → the router's result for that input", async () => {
    const event = storedEvent(issuesOpened());
    const input = {
      type: 'ISSUE_OPENED' as const,
      deliveryId: event.deliveryId,
      receivedAt: event.receivedAt,
      sender: 'dev',
      task: { platform: 'GITHUB' as const, id: '1', externalRef: 'a/b#1' },
    };
    const { router, processor } = setup(() =>
      Promise.resolve({ outcome: 'accepted', input }),
    );

    await expect(processor.process(event)).resolves.toEqual({ status: 'DONE' });
    expect(router.route).toHaveBeenCalledExactlyOnceWith(event, input, {
      workspaceTurn: false,
    });
  });

  it("an intake error passes through as it is (the worker's rule applies)", async () => {
    const error = new ProviderError('GitHub is down', 'transient');
    const { processor } = setup(() => Promise.reject(error));

    await expect(processor.process(storedEvent(issuesOpened()))).rejects.toBe(
      error,
    );
  });
});

describe('WorkflowEventProcessor: an approval’s turn in the coding worker (spec 8, plan WP2)', () => {
  const event = storedEvent(issuesOpened());
  const input = {
    type: 'ISSUE_OPENED' as const,
    deliveryId: event.deliveryId,
    receivedAt: event.receivedAt,
    sender: 'dev',
    task: { platform: 'GITHUB' as const, id: '1', externalRef: 'a/b#1' },
  };

  it('reads the event again with no access lookup, then the router with the pass', async () => {
    const { intake, router, processor } = setup(
      () => Promise.reject(new Error('intake must not run on a turn')),
      () => ({ outcome: 'accepted', input }),
    );

    await expect(
      processor.process(event, { workspaceTurn: true }),
    ).resolves.toEqual({ status: 'DONE' });
    expect(intake.intake).not.toHaveBeenCalled();
    expect(intake.reread).toHaveBeenCalledExactlyOnceWith(event);
    expect(router.route).toHaveBeenCalledExactlyOnceWith(event, input, {
      workspaceTurn: true,
    });
  });

  it('an event the payload rules would ignore now → IGNORED with that reason, never the router', async () => {
    const { router, processor } = setup(
      () => Promise.reject(new Error('intake must not run on a turn')),
      () => ({ outcome: 'ignored', reason: 'other-repo' }),
    );

    await expect(
      processor.process(event, { workspaceTurn: true }),
    ).resolves.toEqual({ status: 'IGNORED', reason: 'other-repo' });
    expect(router.route).not.toHaveBeenCalled();
    expect(router.endOutsideRouter).toHaveBeenCalledExactlyOnceWith(event);
  });
});
