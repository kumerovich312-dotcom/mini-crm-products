import type { Pool, PoolClient } from "pg";

import { getPool } from "@/lib/db/pool";

// The job queue in PostgreSQL (table `jobs`): modules put work here, the worker in job-worker.ts
// does it in the background with retries. Queue a job in the same transaction as the change that
// needs it, so the job exists exactly when the change does. No "use server": server code only.

type Runner = Pool | PoolClient;

export type JobStatus = "queued" | "running" | "done" | "failed" | "cancelled";

export type NewJob = {
  companyId: string;
  /** "<module>.<what>", e.g. "catalog.ai_description", "telegram.send". */
  kind: string;
  payload: Record<string, unknown>;
  /** Not before this moment; default now. */
  runAt?: Date;
  /** A second job with the same company, kind and key is not queued. */
  dedupeKey?: string;
  groupId?: string;
  maxAttempts?: number;
};

/** The job as its handler gets it. */
export type Job = {
  id: string;
  companyId: string;
  kind: string;
  payload: Record<string, unknown>;
  /** This try, from 1. */
  attempt: number;
  maxAttempts: number;
  groupId: string | null;
};

/** A failure that another try will not fix (the product is gone, the chat blocked the bot). */
export class PermanentJobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PermanentJobError";
  }
}

/** Queues one job; false when a job with its dedupe key is already there. */
export async function enqueueJob(job: NewJob, runner: Runner = getPool()): Promise<boolean> {
  const result = await runner.query(
    `insert into jobs (company_id, kind, payload, run_at, dedupe_key, group_id, max_attempts)
     values ($1, $2, $3, coalesce($4, now()), $5, $6, $7)
     on conflict (company_id, kind, dedupe_key) where dedupe_key is not null do nothing`,
    [
      job.companyId,
      job.kind,
      JSON.stringify(job.payload),
      job.runAt ?? null,
      job.dedupeKey ?? null,
      job.groupId ?? null,
      job.maxAttempts ?? 5,
    ],
  );
  return (result.rowCount ?? 0) > 0;
}

/** Many jobs of one kind and group at once (one per product of a bulk action). */
export async function enqueueJobs(
  input: { companyId: string; kind: string; groupId: string | null; maxAttempts?: number; payloads: Array<Record<string, unknown>> },
  runner: Runner = getPool(),
) {
  if (input.payloads.length === 0) return;
  await runner.query(
    `insert into jobs (company_id, kind, payload, group_id, max_attempts, run_at)
     select $1, $2, p.payload, $3, $4, now() + (p.n - 1) * interval '1 millisecond'
     from unnest($5::jsonb[]) with ordinality as p(payload, n)`,
    [input.companyId, input.kind, input.groupId, input.maxAttempts ?? 5, input.payloads.map((payload) => JSON.stringify(payload))],
  );
}

/** Takes the not yet started jobs of a group off the queue ("Остановить"); a running one finishes. */
export async function cancelJobGroup(runner: Runner, companyId: string, groupId: string) {
  const result = await runner.query(
    `update jobs set status = 'cancelled', finished_at = now()
     where company_id = $1 and group_id = $2 and status = 'queued'`,
    [companyId, groupId],
  );
  return result.rowCount ?? 0;
}

/** How the worker runs one kind of job. Registered in job-handlers.ts. */
export type JobHandler = {
  /**
   * Jobs of a lane run a few at a time, lanes side by side: slow AI texts never hold up
   * Telegram messages.
   */
  lane: "ai" | "messages";
  /** How long one try may take; past it the job is taken again (the server stopped mid-way). */
  leaseSeconds: number;
  /** Does the job; what it returns is kept as the job's result. Throw to try again later. */
  run: (job: Job) => Promise<Record<string, unknown> | void>;
  /** Seconds before the next try after a failure; default 30 s, doubling up to an hour. */
  retryDelay?: (attempt: number) => number;
  /** After the job's last state: done, or failed for good. */
  settled?: (job: Job, status: "done" | "failed", error: string | null) => Promise<void>;
};

/** Something the worker does on a timer, e.g. queue the 9:00 digests. Must be safe on many servers. */
export type JobSchedule = { name: string; everySeconds: number; run: () => Promise<void> };
