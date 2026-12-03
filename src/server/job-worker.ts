import { getPool } from "@/lib/db/pool";
import { getErrorMessage, logAppError } from "@/lib/errors";
import { JOB_HANDLERS, JOB_SCHEDULES } from "@/server/job-handlers";
import { PermanentJobError, type Job, type JobHandler } from "@/server/jobs";

// The worker of the job queue, inside the web server (started from src/instrumentation.ts).
// Every 2 seconds each lane with a free place takes the next ready job (`for update skip locked`:
// another server never takes the same one), runs its handler and marks it done, or queues it again
// with a pause, or fails it after the last try. Jobs whose server stopped mid-way are taken again
// when their lease ends. JOBS_WORKER=off turns the worker off on a server.

const POLL_MS = 2_000;
const LEASE_CHECK_MS = 30_000;
const CLEANUP_MS = 3_600_000;
const SCHEDULE_FIRST_RUN_MS = 15_000;
const LANE_SIZE: Record<JobHandler["lane"], number> = { ai: 1, messages: 3 };

type Row = {
  id: string;
  company_id: string;
  kind: string;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
  group_id: string | null;
};

type WorkerState = { active: Record<JobHandler["lane"], number>; stopped: boolean };

const globalState = globalThis as typeof globalThis & { __jobWorker?: WorkerState };

function toJob(row: Row): Job {
  return {
    id: row.id,
    companyId: row.company_id,
    kind: row.kind,
    payload: row.payload ?? {},
    attempt: row.attempts,
    maxAttempts: row.max_attempts,
    groupId: row.group_id,
  };
}

function kindsOf(lane: JobHandler["lane"]) {
  return Object.entries(JOB_HANDLERS)
    .filter(([, handler]) => handler.lane === lane)
    .map(([kind]) => kind);
}

function defaultDelay(attempt: number) {
  return Math.min(3600, 30 * 2 ** Math.max(0, attempt - 1));
}

async function claim(lane: JobHandler["lane"]): Promise<Row | null> {
  const kinds = kindsOf(lane);
  if (kinds.length === 0) return null;
  const lease = Math.max(...kinds.map((kind) => JOB_HANDLERS[kind].leaseSeconds));
  const result = await getPool().query<Row>(
    `update jobs set status = 'running', attempts = attempts + 1, locked_until = now() + make_interval(secs => $2)
     where id = (
       select id from jobs
       where status = 'queued' and run_at <= now() and kind = any($1::text[])
       order by run_at, created_at
       limit 1
       for update skip locked
     )
     returning id, company_id, kind, payload, attempts, max_attempts, group_id`,
    [kinds, lease],
  );
  return result.rows[0] ?? null;
}

async function settle(handler: JobHandler, job: Job, status: "done" | "failed", error: string | null) {
  if (!handler.settled) return;
  try {
    await handler.settled(job, status, error);
  } catch (settleError) {
    logAppError("Job settle error", { kind: job.kind, id: job.id, error: getErrorMessage(settleError) });
  }
}

async function runOne(row: Row) {
  const handler = JOB_HANDLERS[row.kind];
  const job = toJob(row);
  const pool = getPool();
  try {
    const result = await handler.run(job);
    await pool.query(
      `update jobs set status = 'done', locked_until = null, finished_at = now(), result = $2, last_error = null
       where id = $1 and status = 'running'`,
      [job.id, result ? JSON.stringify(result) : null],
    );
    await settle(handler, job, "done", null);
  } catch (error) {
    const message = getErrorMessage(error).slice(0, 1000);
    const final = error instanceof PermanentJobError || job.attempt >= job.maxAttempts;
    if (final) {
      await pool.query(
        `update jobs set status = 'failed', locked_until = null, finished_at = now(), last_error = $2
         where id = $1 and status = 'running'`,
        [job.id, message],
      );
      if (!(error instanceof PermanentJobError)) logAppError("Job failed", { kind: job.kind, id: job.id, error: message });
      await settle(handler, job, "failed", message);
    } else {
      const delay = (handler.retryDelay ?? defaultDelay)(job.attempt);
      await pool.query(
        `update jobs set status = 'queued', locked_until = null, run_at = now() + make_interval(secs => $2), last_error = $3
         where id = $1 and status = 'running'`,
        [job.id, delay, message],
      );
    }
  }
}

async function fillLane(state: WorkerState, lane: JobHandler["lane"]) {
  while (!state.stopped && state.active[lane] < LANE_SIZE[lane]) {
    const row = await claim(lane);
    if (!row) return;
    state.active[lane] += 1;
    void runOne(row)
      .catch((error) => logAppError("Job worker error", error))
      .finally(() => {
        state.active[lane] -= 1;
      });
  }
}

/** Jobs whose lease ended (their server stopped): queued again, or failed after the last try. */
async function recoverLeases() {
  const result = await getPool().query<Row & { status: string }>(
    `update jobs
     set status = case when attempts >= max_attempts then 'failed' else 'queued' end,
         locked_until = null,
         finished_at = case when attempts >= max_attempts then now() end,
         last_error = 'Задача не успела выполниться: сервер остановился или ответ шёл слишком долго.'
     where status = 'running' and locked_until < now()
     returning id, company_id, kind, payload, attempts, max_attempts, group_id, status`,
  );
  for (const row of result.rows) {
    const handler = JOB_HANDLERS[row.kind];
    if (handler && row.status === "failed") await settle(handler, toJob(row), "failed", "lease expired");
  }
}

/** Finished jobs are kept a while for the screens and the investigation of failures. */
async function cleanup() {
  await getPool().query(
    `delete from jobs
     where (status in ('done', 'cancelled') and finished_at < now() - interval '14 days')
        or (status = 'failed' and finished_at < now() - interval '60 days')`,
  );
}

function every(ms: number, task: () => Promise<void>, label: string) {
  const timer = setInterval(() => {
    task().catch((error) => logAppError(label, error));
  }, ms);
  timer.unref?.();
}

export function startJobWorker() {
  if (globalState.__jobWorker) return;
  const state: WorkerState = { active: { ai: 0, messages: 0 }, stopped: false };
  globalState.__jobWorker = state;

  const lanes = Object.keys(LANE_SIZE) as Array<JobHandler["lane"]>;
  let busy = false;
  every(
    POLL_MS,
    async () => {
      if (busy) return;
      busy = true;
      try {
        for (const lane of lanes) await fillLane(state, lane);
      } finally {
        busy = false;
      }
    },
    "Job worker poll error",
  );
  every(LEASE_CHECK_MS, recoverLeases, "Job lease check error");
  every(CLEANUP_MS, cleanup, "Job cleanup error");
  for (const schedule of JOB_SCHEDULES) {
    every(schedule.everySeconds * 1000, schedule.run, `Job schedule ${schedule.name} error`);
    // Soon after a start too: a restart at 9:05 should not hold the morning messages for a whole interval.
    setTimeout(() => schedule.run().catch((error) => logAppError(`Job schedule ${schedule.name} error`, error)), SCHEDULE_FIRST_RUN_MS).unref?.();
  }
  recoverLeases().catch((error) => logAppError("Job lease check error", error));
}
