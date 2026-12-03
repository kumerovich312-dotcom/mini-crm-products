// Runs once when the web server starts: starts the job queue's worker (src/server/job-worker.ts).
// Not during `next build`, not in the edge runtime, and not where JOBS_WORKER=off.
// The import stays inside the NEXT_RUNTIME check: the edge bundle then leaves the worker out.

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (process.env.NEXT_PHASE === "phase-production-build" || process.env.JOBS_WORKER === "off") return;
    const { startJobWorker } = await import("@/server/job-worker");
    startJobWorker();
  }
}
