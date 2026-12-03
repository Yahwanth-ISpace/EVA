/** Format a timestamp from the API (e.g. Mongo `savedAt`) for table display. */
export function formatSavedAtDisplay(raw: string | undefined | null): string {
  if (!raw?.trim()) return "—";
  const d = new Date(raw);
  if (!Number.isFinite(d.getTime())) return raw;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Date only (no time) — e.g. admin appointments table. */
export function formatSavedAtDateOnly(raw: string | undefined | null): string {
  if (!raw?.trim()) return "—";
  const d = new Date(raw);
  if (!Number.isFinite(d.getTime())) return raw;
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function savedAtToMillis(raw: string | undefined | null): number {
  if (!raw?.trim()) return 0;
  const t = new Date(raw).getTime();
  return Number.isFinite(t) ? t : 0;
}

export type DateBucket = "today" | "lastWeek" | "earlier";

export const DATE_BUCKET_LABEL: Record<DateBucket, string> = {
  today: "Today",
  lastWeek: "Last week",
  earlier: "Earlier",
};

/**
 * Buckets a timestamp relative to the user's local calendar:
 * - today: since local midnight
 * - lastWeek: the 7 days before today
 * - earlier: anything older (or missing/invalid dates)
 */
export function getDateBucket(
  raw: string | undefined | null,
  now: Date = new Date(),
): DateBucket {
  const t = savedAtToMillis(raw);
  if (!t) return "earlier";
  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  ).getTime();
  if (t >= startOfToday) return "today";
  const startOfLastWeek = startOfToday - 7 * 24 * 60 * 60 * 1000;
  if (t >= startOfLastWeek) return "lastWeek";
  return "earlier";
}
