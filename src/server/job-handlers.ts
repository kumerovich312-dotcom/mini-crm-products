import { AI_DESCRIPTION_JOB, aiDescriptionJob } from "@/modules/catalog/ai-bulk-job";
import { TELEGRAM_SCHEDULES } from "@/modules/telegram/notices";
import { TELEGRAM_SEND_JOB, telegramSendJob } from "@/modules/telegram/send";
import type { JobHandler, JobSchedule } from "@/server/jobs";

// What the job worker knows how to do: job kind → its handler, and the timers. A module adds its
// background work here.

export const JOB_HANDLERS: Record<string, JobHandler> = {
  [AI_DESCRIPTION_JOB]: aiDescriptionJob,
  [TELEGRAM_SEND_JOB]: telegramSendJob,
};

export const JOB_SCHEDULES: JobSchedule[] = [...TELEGRAM_SCHEDULES];
