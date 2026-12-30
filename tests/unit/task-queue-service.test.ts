import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { AppError } from '../../src/core/errors.js';
import { TaskQueueService } from '../../src/infra/storage/task-queue-service.js';

describe('task queue service', () => {
  it('replays pending state from wal', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mv5-queue-service-'));
    const walPath = join(dir, 'queue.wal');
    const queue = new TaskQueueService({
      walPath,
      mode: 'financial',
      maxPendingTasks: 10,
    });

    const t1 = queue.enqueue({ type: 'chat.generate', metadata: { requestId: 'r1' } });
    const t2 = queue.enqueue({ type: 'chat.generate', metadata: { requestId: 'r2' } });
    expect(queue.finish(t1.taskId, 'completed')).toBe(true);
    expect(queue.finish('unknown', 'completed')).toBe(false);

    const snapshotBeforeRestart = queue.snapshot();
    expect(snapshotBeforeRestart.resumePolicy).toBe('keep');
    expect(snapshotBeforeRestart.pendingTasks).toBe(1);
    expect(snapshotBeforeRestart.totalEnqueued).toBe(2);
    expect(snapshotBeforeRestart.totalFinished).toBe(1);
    expect(snapshotBeforeRestart.lastResume).toBeNull();

    const queueAfterRestart = new TaskQueueService({
      walPath,
      mode: 'financial',
      maxPendingTasks: 10,
    });
    const snapshotAfterRestart = queueAfterRestart.snapshot();
    expect(snapshotAfterRestart.pendingTasks).toBe(1);
    expect(snapshotAfterRestart.recoveredPendingTasks).toBe(1);
    expect(snapshotAfterRestart.totalEnqueued).toBe(2);
    expect(snapshotAfterRestart.totalFinished).toBe(1);
    expect(queueAfterRestart.finish(t2.taskId, 'failed')).toBe(true);
  });

  it('fails fast when pending queue is full', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mv5-queue-full-'));
    const walPath = join(dir, 'queue.wal');
    const queue = new TaskQueueService({
      walPath,
      mode: 'financial',
      maxPendingTasks: 1,
    });

    queue.enqueue({ type: 'chat.generate', metadata: { requestId: 'r1' } });

    try {
      queue.enqueue({ type: 'chat.generate', metadata: { requestId: 'r2' } });
      expect.fail('expected overload error');
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      const appError = error as AppError;
      expect(appError.code).toBe('OVERLOAD');
      expect(appError.statusCode).toBe(429);
    }
  });

  it('applies fail resume policy to recovered tasks on restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mv5-queue-resume-fail-'));
    const walPath = join(dir, 'queue.wal');
    const queue = new TaskQueueService({
      walPath,
      mode: 'financial',
      maxPendingTasks: 10,
    });

    queue.enqueue({
      type: 'chat.generate',
      requestId: 'req-1',
      payload: { input: 'hello', provider: 'auto', strategy: 'default' },
    });

    const restarted = new TaskQueueService({
      walPath,
      mode: 'financial',
      maxPendingTasks: 10,
      resumePolicy: 'fail',
    });
    const before = restarted.snapshot();
    expect(before.pendingTasks).toBe(1);
    expect(before.recoveredPendingTasks).toBe(1);

    const resume = await restarted.resumeRecoveredPending();
    expect(resume.policy).toBe('fail');
    expect(resume.scanned).toBe(1);
    expect(resume.failed).toBe(1);
    expect(resume.redispatched).toBe(0);
    expect(resume.errors).toEqual([]);

    const after = restarted.snapshot();
    expect(after.pendingTasks).toBe(0);
    expect(after.recoveredPendingTasks).toBe(0);
    expect(after.totalFinished).toBe(1);
    expect(after.lastResume?.policy).toBe('fail');
    expect(after.lastResume?.scanned).toBe(1);
  });

  it('applies redispatch resume policy with deterministic outcomes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mv5-queue-resume-redispatch-'));
    const walPath = join(dir, 'queue.wal');
    const queue = new TaskQueueService({
      walPath,
      mode: 'financial',
      maxPendingTasks: 10,
    });

    const a = queue.enqueue({
      type: 'chat.generate',
      requestId: 'req-a',
      payload: { input: 'hello-a', provider: 'auto', strategy: 'default' },
    });
    const b = queue.enqueue({
      type: 'chat.generate',
      requestId: 'req-b',
      payload: { input: 'hello-b', provider: 'auto', strategy: 'default' },
    });

    const restarted = new TaskQueueService({
      walPath,
      mode: 'financial',
      maxPendingTasks: 10,
      resumePolicy: 'redispatch',
    });

    const seen: string[] = [];
    const resume = await restarted.resumeRecoveredPending({
      redispatch: async (task) => {
        seen.push(task.taskId);
        return task.taskId === b.taskId ? 'canceled' : 'completed';
      },
    });

    expect(resume.policy).toBe('redispatch');
    expect(resume.scanned).toBe(2);
    expect(resume.redispatched).toBe(1);
    expect(resume.canceled).toBe(1);
    expect(resume.failed).toBe(0);
    expect(seen).toContain(a.taskId);
    expect(seen).toContain(b.taskId);

    const snapshot = restarted.snapshot();
    expect(snapshot.pendingTasks).toBe(0);
    expect(snapshot.recoveredPendingTasks).toBe(0);
    expect(snapshot.totalFinished).toBe(2);
    expect(snapshot.resumePolicy).toBe('redispatch');
    expect(snapshot.lastResume?.policy).toBe('redispatch');
    expect(snapshot.lastResume?.scanned).toBe(2);
  });

  it('keeps independently initialised instances coherent through the shared wal', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mv5-queue-shared-'));
    const walPath = join(dir, 'queue.wal');
    const a = new TaskQueueService({ walPath, maxPendingTasks: 2 });
    const b = new TaskQueueService({ walPath, maxPendingTasks: 2 });

    const first = a.enqueue({ type: 'chat.generate', metadata: { requestId: 'r1' } });
    // B was initialised before A enqueued; it still sees the shared state.
    expect(b.snapshot().pendingTasks).toBe(1);
    expect(b.listPending().map((task) => task.taskId)).toEqual([first.taskId]);

    const second = b.enqueue({ type: 'chat.generate', metadata: { requestId: 'r2' } });
    expect(a.snapshot().pendingTasks).toBe(2);
    expect(b.snapshot().pendingTasks).toBe(2);

    // Whichever process asks can finish a task the other one enqueued.
    expect(b.finish(first.taskId, 'completed')).toBe(true);
    expect(a.snapshot()).toMatchObject({ pendingTasks: 1, totalEnqueued: 2, totalFinished: 1 });
    expect(a.finish(first.taskId, 'completed')).toBe(false);
    expect(b.finish(second.taskId, 'failed')).toBe(true);

    const restarted = new TaskQueueService({ walPath, maxPendingTasks: 2 });
    expect(restarted.snapshot()).toMatchObject({
      pendingTasks: 0,
      totalEnqueued: 2,
      totalFinished: 2,
    });
  });

  it('enforces the pending capacity across instances sharing one wal', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mv5-queue-shared-full-'));
    const walPath = join(dir, 'queue.wal');
    const a = new TaskQueueService({ walPath, maxPendingTasks: 1 });
    const b = new TaskQueueService({ walPath, maxPendingTasks: 1 });

    a.enqueue({ type: 'chat.generate', metadata: { requestId: 'r1' } });

    try {
      b.enqueue({ type: 'chat.generate', metadata: { requestId: 'r2' } });
      expect.fail('expected overload error');
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      const appError = error as AppError;
      expect(appError.code).toBe('OVERLOAD');
      expect(appError.statusCode).toBe(429);
    }

    const restarted = new TaskQueueService({ walPath, maxPendingTasks: 1 });
    expect(restarted.snapshot().pendingTasks).toBe(1);
  });

  it('retains pending work across repeated segment rotations', () => {
    const walPath = join(mkdtempSync(join(tmpdir(), 'queue-rotate-')), 'queue.wal');
    const queue = new TaskQueueService({ walPath, maxWalBytes: 64 });
    const a = queue.enqueue({ type: 'first' });
    const b = queue.enqueue({ type: 'second' });
    expect(queue.finish(a.taskId, 'completed')).toBe(true);
    const restarted = new TaskQueueService({ walPath });
    expect(restarted.listPending().map((t) => t.taskId)).toEqual([b.taskId]);
    expect(restarted.finish(b.taskId, 'completed')).toBe(true);
    expect(queue.listPending()).toEqual([]);
  });
});
