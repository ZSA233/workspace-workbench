import { randomUUID } from 'node:crypto';

type Outcome = { value: unknown } | { error: unknown };
type Job = { result: Promise<Outcome>; expiry?: ReturnType<typeof setTimeout> };

// Paseo can time out a single plugin RPC before the platform finishes.
// Each continuation waits on the same invocation inside its live project
// connection. Durable recovery still uses the original request journal.
const active = new WeakMap<object, Map<string, Job>>();
export async function waitForStatus(owner: object, work: string | (() => Promise<unknown>), waitMs = 8_000) {
  const jobs = active.get(owner) ?? new Map<string, Job>();
  const ticket = typeof work === 'string' ? work : randomUUID();
  if (typeof work === 'function') {
    if (jobs.size >= 32) throw Error('resource_status_busy');
    const job: Job = {
      result: Promise.resolve()
        .then(work)
        .then(
          (value) => ({ value }),
          (error) => ({ error }),
        ),
    };
    active.set(owner, jobs);
    jobs.set(ticket, job);
    void job.result.then(() => {
      job.expiry = setTimeout(() => jobs.delete(ticket), 60_000);
      job.expiry.unref();
    });
  }
  const job = jobs.get(ticket);
  if (!job) throw Error('resource_wait_expired');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const outcome = await Promise.race([
      job.result,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), waitMs);
      }),
    ]);
    if (!outcome) return { statusWaitTicket: ticket };
    clearTimeout(job.expiry);
    jobs.delete(ticket);
    if ('error' in outcome) throw outcome.error;
    return outcome.value;
  } finally {
    clearTimeout(timer);
  }
}
