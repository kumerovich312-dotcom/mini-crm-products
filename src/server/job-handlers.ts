import { AI_DESCRIPTION_JOB, aiDescriptionJob } from "@/modules/catalog/ai-bulk-job";
import type { JobHandler, JobSchedule } from "@/server/jobs";

// What the job worker knows how to do: job kind → its handler, and the timers. A module adds its
// background work here.

export const JOB_HANDLERS: Record<string, JobHandler> = {
  [AI_DESCRIPTION_JOB]: aiDescriptionJob,
};

export const JOB_SCHEDULES: JobSchedule[] = [];
