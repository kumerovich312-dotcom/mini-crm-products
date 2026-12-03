import type { AiTone } from "@/modules/catalog/ai-description";
import type { BulkResult } from "@/modules/catalog/bulk";

// «Описания с ИИ» for many products: what the page and the server agree on (pure, safe for the browser).
// The texts are written one product after another by the job queue and saved at once with the
// «✦ ИИ · проверить» mark; the page shows the run's progress and may stop it.

/** Products of one run: the AI writes one after another, about 10 seconds each. */
export const MAX_AI_BULK_PRODUCTS = 500;

export type AiBulkPart = "short" | "description" | "keywords";

export const AI_BULK_PARTS: Array<{ key: AiBulkPart; label: string; short: string }> = [
  { key: "short", label: "Краткое описание", short: "краткое" },
  { key: "description", label: "Полное описание", short: "полное" },
  { key: "keywords", label: "Ключевые слова", short: "ключевые слова" },
];

export type AiBulkOptions = {
  parts: AiBulkPart[];
  /** Write only the parts a product does not have yet; keywords are added to the ones it has. */
  onlyEmpty: boolean;
  tone: AiTone;
};

export type AiStartResult = {
  /** Products queued; 0 when every chosen product was left out. */
  queued: number;
  skipped: BulkResult["skipped"];
};

export type AiRunStatus = "running" | "stopped" | "finished";

export type AiRunView = {
  id: string;
  status: AiRunStatus;
  /** Why the run stopped by itself (the OpenAI key, the balance). */
  stopReason: string | null;
  parts: AiBulkPart[];
  onlyEmpty: boolean;
  tone: AiTone;
  startedByName: string;
  createdAt: string;
  finishedAt: string | null;
  /** Products queued at the start. */
  total: number;
  /** Products the AI has finished with: written, left out or failed. */
  done: number;
  written: number;
  failed: number;
  /** Left out at the start («описание уже есть») and while writing (filled in meanwhile, deleted). */
  skipped: BulkResult["skipped"];
  /** Not written because the run was stopped. */
  cancelled: number;
  /** Products waiting and the one being written, for the marks in the list. */
  queuedIds: string[];
  writingIds: string[];
  /** About how long the rest will take; null until the first product is done. */
  secondsLeft: number | null;
  /** May stop the run and start a new one. */
  canManage: boolean;
};
