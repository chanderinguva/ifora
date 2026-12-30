/** Presentation-only interpretation of the existing provisioning list snapshot. */
export type EvidenceFilter = "all" | "attention" | "not-tested" | "enabled" | "off";
type Timestamp = { iso: string; label: string };
type RecordedTest =
  | { state: "passed" | "failed"; timestamp: Timestamp }
  | { state: "not-tested" | "unknown" };

/** Accept the timezone-bearing ISO timestamps from the list contract, rejecting impossible dates.
 * Keep the source fractional precision when converting to UTC rather than truncating to milliseconds. */
function utcTimestamp(value: unknown): Timestamp | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return null;
  const [, year, month, day, hour, minute, second, fraction = "", offset] = match;
  const y = Number(year), m = Number(month), d = Number(day);
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (y === 0 || m < 1 || m > 12 || d < 1 || d > days[m - 1] ||
      Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59 ||
      (offset !== "Z" && (Number(offset.slice(1, 3)) > 23 || Number(offset.slice(4)) > 59))) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  const canonical = new Date(ms).toISOString();
  if (!/^\d{4}-/.test(canonical) || canonical.startsWith("0000")) return null;
  const iso = canonical.slice(0, 19) + fraction + "Z";
  return { iso, label: iso.slice(0, -1).replace("T", " ") + " UTC" };
}

export function recordedTest(value: unknown): RecordedTest {
  if (typeof value !== "object" || value === null) return { state: "unknown" };
  const { at, ok } = value as { at?: unknown; ok?: unknown };
  if (at === null && ok === null) return { state: "not-tested" };
  const timestamp = utcTimestamp(at);
  if (typeof ok !== "boolean" || !timestamp) return { state: "unknown" };
  return { state: ok ? "passed" : "failed", timestamp };
}

/** Only nonnegative, safely representable integers are known counts; missing is not zero. */
export function recordedCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function connectionEvidence(app: {
  enabled?: unknown; last_test?: unknown; provisioned?: unknown; queued?: unknown;
  failed_tasks?: unknown; errors?: unknown;
}) {
  const test = recordedTest(app.last_test);
  const enabled = typeof app.enabled === "boolean" ? app.enabled : null;
  const synced = recordedCount(app.provisioned), queued = recordedCount(app.queued);
  const failed = recordedCount(app.failed_tasks), errors = recordedCount(app.errors);
  const attention = test.state === "failed" || (failed !== null && failed > 0) || (errors !== null && errors > 0);
  const noRecordedFailures = test.state === "passed" && failed === 0 && errors === 0;
  return { test, enabled, synced, queued, failed, errors, attention, noRecordedFailures };
}

export function matchesEvidence(filter: EvidenceFilter, evidence: ReturnType<typeof connectionEvidence>) {
  switch (filter) {
    case "all": return true;
    case "attention": return evidence.attention;
    case "not-tested": return evidence.test.state === "not-tested";
    case "enabled": return evidence.enabled === true;
    case "off": return evidence.enabled === false;
  }
}
