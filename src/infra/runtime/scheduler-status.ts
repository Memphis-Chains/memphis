/** Persisted status contract shared by execution and diagnostics. */
export const SCHEDULER_TASK_STATUSES = [
  'pending',
  'running',
  'success',
  'failed',
  'skipped',
  'timed_out',
] as const;
export type SchedulerTaskStatus = (typeof SCHEDULER_TASK_STATUSES)[number];
export function isSchedulerTaskStatus(value: unknown): value is SchedulerTaskStatus {
  return (
    typeof value === 'string' && (SCHEDULER_TASK_STATUSES as readonly string[]).includes(value)
  );
}

export function isSchedulerTaskOutcome(
  value: unknown,
): value is Exclude<SchedulerTaskStatus, 'pending' | 'running'> {
  return isSchedulerTaskStatus(value) && value !== 'pending' && value !== 'running';
}

/** Recovery closes an interrupted attempt before the next one can start. */
export function isValidSchedulerTaskTransition(from: unknown, to: unknown): boolean {
  if (from === 'running') return isSchedulerTaskOutcome(to);
  return to === 'running' && (from === null || from === 'pending' || isSchedulerTaskOutcome(from));
}
