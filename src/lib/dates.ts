// The shop's own clock: dates of documents and times on screens follow APP_TIME_ZONE, not the database's UTC day.

export const APP_TIME_ZONE = process.env.APP_TIME_ZONE || "Asia/Bishkek";

/** "2026-12-03" — today in the app's time zone. */
export function todayInAppZone(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: APP_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}
