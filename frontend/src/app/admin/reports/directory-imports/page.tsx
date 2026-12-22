"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { PageHeader, selectFieldClass, td, th } from "@/components/bits";
import { Button } from "@/components/ui/button";
import { http } from "@/lib/http";

type Mode = "create_only" | "mixed";
type Summary = { id: number; timestamp: string; mode?: unknown; counts?: unknown; mixed_counts?: unknown };
type SummaryPage = { items: Summary[]; total: number; as_of: string };
type Load = { key: string; data?: SummaryPage; error?: true };

const legacyColumns = ["Processed", "Created", "Not created", "Invitations requested"];
const mixedColumns = ["Selected", "Created", "Updated"];
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function valuesFor(row: Summary, mode: Mode): (number | string)[] | null {
  if (mode === "mixed") {
    const value = row.mixed_counts;
    if (row.mode !== "mixed" || !isRecord(value)) return null;
    const { selected, created, updated } = value;
    if (!isCount(selected) || !isCount(created) || !isCount(updated) || created + updated !== selected) return null;
    return [selected, created, updated];
  }
  if (row.mode !== undefined && row.mode !== "create_only") return null;
  if (!isRecord(row.counts)) return null;
  const { processed, created, not_created, invitations_requested } = row.counts;
  if (!isCount(processed) || !isCount(created) || !isCount(not_created) || typeof invitations_requested !== "boolean"
    || created + not_created !== processed) return null;
  return [processed, created, not_created, invitations_requested ? "Yes" : "No"];
}

export default function DirectoryImportsPage() {
  const [mode, setMode] = useState<Mode>("create_only");
  const [days, setDays] = useState("7");
  const [page, setPage] = useState(1);
  const [anchor, setAnchor] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<Load | null>(null);
  const key = `${mode}/${days}/${page}/${attempt}/${anchor ?? ""}`;
  const current = load?.key === key ? load : null;
  useEffect(() => {
    let active = true;
    const query = new URLSearchParams({ days, page: String(page) });
    if (anchor) query.set("as_of", anchor);
    if (mode === "mixed") query.set("mode", mode);
    http<SummaryPage>(`/admin/audit/reports/directory-imports?${query}`).then(
      (data) => { if (active) setLoad({ key, data }); },
      () => { if (active) setLoad({ key, error: true }); },
    );
    return () => { active = false; };
  }, [days, page, key, anchor, mode]);

  const cols = mode === "mixed" ? mixedColumns : legacyColumns;
  const resetPage = () => { setAnchor(null); setPage(1); setAttempt((n) => n + 1); };
  return (
    <>
      <PageHeader title="Directory imports" />
      <p className="mb-4 text-sm text-muted-foreground">
        Recorded completed runs only. Interrupted imports without an audit summary are not shown.
        Counts describe the import, not current account status.{" "}
        {mode === "mixed"
          ? "Selected counts only the rows chosen for the committed run, not every row in the uploaded file."
          : "Invitations requested does not mean delivered."}
      </p>
      <div className="mb-4 flex flex-wrap items-center gap-4">
        <label className="flex items-center gap-2 text-sm">Import mode
          <select className={selectFieldClass} value={mode} onChange={(event) => { setMode(event.target.value === "mixed" ? "mixed" : "create_only"); resetPage(); }}>
            <option value="create_only">Create-only</option>
            <option value="mixed">Mixed create/update</option>
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm">Date range
          <select className={selectFieldClass} value={days} onChange={(event) => { setDays(event.target.value); resetPage(); }}>
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
          </select>
        </label>
        <Link className="text-sm underline" href={mode === "mixed" ? "/admin/audit?action=USERS_MIXED_IMPORTED" : "/admin/audit?action=USERS_IMPORTED"}>
          View {mode === "mixed" ? "mixed" : "create-only"} summaries in System Log
        </Link>
      </div>
      {!current && <p role="status">Loading import summaries…</p>}
      {current?.error && <div role="alert">Could not load import summaries. <Button onClick={resetPage}>Retry</Button></div>}
      {current?.data && (
        <p className="mb-2 text-sm text-muted-foreground">
          {current.data.total} {current.data.total === 1 ? "recorded run" : "recorded runs"} in this UTC window
        </p>
      )}
      {current?.data && (current.data.items.length ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Recorded directory import summaries</caption>
            <thead><tr>{["Completed (UTC)", "Summary event ID", ...cols].map((column) =>
              <th key={column} scope="col" className={th}>{column}</th>)}</tr></thead>
            <tbody>{current.data.items.map((row) => {
              const values = valuesFor(row, mode);
              const date = typeof row.timestamp === "string" ? new Date(row.timestamp) : null;
              return (
                <tr key={row.id}>
                  <td className={td}>{date && Number.isFinite(date.getTime()) ? <time dateTime={row.timestamp}>{date.toISOString().slice(0, 19).replace("T", " ")}</time> : "Time unavailable"}</td>
                  <td className={td}>#{row.id}</td>
                  {values ? values.map((value, index) => <td key={cols[index]} className={td}>{value}</td>)
                    : <td className={td} colSpan={cols.length}>Counts unavailable for this run</td>}
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      ) : <p role="status">{page === 1 ? "No recorded import summaries in this date range." : "No records remain on this page."}</p>)}
      {current?.data && (page > 1 || current.data.total > 25) && (
        <nav className="mt-4 flex items-center gap-2" aria-label="Import report pages">
          <Button variant="outline" disabled={page === 1} onClick={() => { setAnchor(current.data!.as_of); setPage(page - 1); }}>Previous</Button>
          <span>Page {page}</span>
          <Button variant="outline" disabled={page * 25 >= current.data.total} onClick={() => { setAnchor(current.data!.as_of); setPage(page + 1); }}>Next</Button>
        </nav>
      )}
    </>
  );
}
