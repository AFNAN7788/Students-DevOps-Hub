// Shared display helpers for GitHub Actions pipeline data.

export const PIPELINE_STATUS_LABELS = {
  pending: "Queued",
  running: "In progress",
  success: "Success",
  failed: "Failure",
  cancelled: "Cancelled",
  skipped: "Skipped",
};

export function formatDuration(ms) {
  if (ms == null) return "—";
  if (ms < 1000) return "<1s";
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

export function formatDateTime(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}
