"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Info } from "lucide-react";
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
      <div className="mb-4 flex items-start gap-2.5 rounded-lg border bg-card px-4 py-3 text-sm text-muted-foreground">
        <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <p className="leading-relaxed">
          <span className="font-medium text-foreground">Recorded completed runs only.</span>{" "}
          Interrupted imports without an audit summary are not shown.
          Counts describe the import, not current account status.{" "}
          {mode === "mixed"
            ? "Selected counts only the rows chosen for the committed run, not every row in the uploaded file."
            : "Invitations requested does not mean delivered."}
        </p>
      </div>
      <div className="rounded-lg border bg-card">
        <div className="border-b p-4">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,15rem)_minmax(0,12rem)_1fr] lg:items-end">
            <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">Import mode
              <select className={selectFieldClass} value={mode} onChange={(event) => { setMode(event.target.value === "mixed" ? "mixed" : "create_only"); resetPage(); }}>
                <option value="create_only">Create-only</option>
                <option value="mixed">Mixed create/update</option>
              </select>
            </label>
            <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">Date range
              <select className={selectFieldClass} value={days} onChange={(event) => { setDays(event.target.value); resetPage(); }}>
                <option value="7">Last 7 days</option>
                <option value="30">Last 30 days</option>
              </select>
            </label>
            <Link className="inline-flex min-h-9 items-center gap-1.5 self-end rounded-sm text-sm font-medium text-primary underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring lg:justify-self-end"
              href={mode === "mixed" ? "/admin/audit?action=USERS_MIXED_IMPORTED" : "/admin/audit?action=USERS_IMPORTED"}>
              View {mode === "mixed" ? "mixed" : "create-only"} summaries in System Log
              <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            </Link>
          </div>
        </div>
        {!current && <p className="px-4 py-8 text-center text-sm text-muted-foreground" role="status">Loading import summaries…</p>}
        {current?.error && <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-6 text-sm" role="alert">
          <span className="font-medium text-bad">Could not load import summaries.</span>
          <Button variant="outline" onClick={resetPage}>Retry</Button>
        </div>}
        {current?.data && (
          <div className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-4">
            <h2 className="text-base font-semibold">Recorded import summaries</h2>
            <p role="status" className="text-sm tabular-nums text-muted-foreground">
              {current.data.total} {current.data.total === 1 ? "recorded run" : "recorded runs"} in this UTC window
            </p>
            {!!current.data.items.length && <p className="basis-full text-xs text-muted-foreground lg:hidden">Scroll the table to view every column.</p>}
          </div>
        )}
        {current?.data && (current.data.items.length ? (
          <div role="region" aria-label="Recorded import summaries" tabIndex={0}
            className="overflow-x-auto border-t outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
            <table className="w-full min-w-[680px] text-sm">
              <caption className="sr-only">Recorded directory import summaries</caption>
              <thead className="bg-muted/50"><tr>{["Completed (UTC)", "Summary event ID", ...cols].map((column, index) =>
                <th key={column} scope="col" className={`${th} whitespace-nowrap ${index >= 2 ? "text-right" : ""}`}>{column}</th>)}</tr></thead>
              <tbody className="divide-y">{current.data.items.map((row) => {
                const values = valuesFor(row, mode);
                const date = typeof row.timestamp === "string" ? new Date(row.timestamp) : null;
                return (
                  <tr key={row.id}>
                    <td className={`${td} whitespace-nowrap tabular-nums`}>{date && Number.isFinite(date.getTime()) ? <time dateTime={row.timestamp}>{date.toISOString().slice(0, 19).replace("T", " ")}</time> : "Time unavailable"}</td>
                    <td className={`${td} whitespace-nowrap font-mono text-muted-foreground`}>#{row.id}</td>
                    {values ? values.map((value, index) => {
                      const notCreated = mode === "create_only" && index === 2 && typeof value === "number" && value > 0;
                      return <td key={cols[index]} className={`${td} whitespace-nowrap text-right tabular-nums`}>
                        {notCreated
                          ? <span className="inline-flex min-w-7 justify-center rounded-md border border-warn/40 bg-warn/10 px-1.5 py-0.5 font-semibold text-warn">{value}</span>
                          : value}
                      </td>;
                    }) : <td className={`${td} italic text-muted-foreground`} colSpan={cols.length}>Counts unavailable for this run</td>}
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        ) : <p className="border-t px-4 py-10 text-center text-sm text-muted-foreground" role="status">
          {page === 1 ? "No recorded import summaries in this date range." : "No records remain on this page."}
        </p>)}
        {current?.data && (page > 1 || current.data.total > 25) && (
          <nav className="flex flex-wrap items-center justify-end gap-2 border-t px-4 py-3 text-sm" aria-label="Import report pages">
            <Button variant="outline" disabled={page === 1} onClick={() => { setAnchor(current.data!.as_of); setPage(page - 1); }}>Previous</Button>
            <span className="tabular-nums text-muted-foreground">Page {page}</span>
            <Button variant="outline" disabled={page * 25 >= current.data.total} onClick={() => { setAnchor(current.data!.as_of); setPage(page + 1); }}>Next</Button>
          </nav>
        )}
      </div>
    </>
  );
}
