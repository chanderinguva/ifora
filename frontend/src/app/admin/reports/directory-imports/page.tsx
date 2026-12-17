"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { PageHeader, fieldClass, td, th } from "@/components/bits";
import { Button } from "@/components/ui/button";
import { http } from "@/lib/http";

type Counts = { processed: number; created: number; not_created: number; invitations_requested: boolean };
type SummaryPage = { items: { id: number; timestamp: string; counts: Counts | null }[]; total: number; as_of: string };
type Load = { key: string; data?: SummaryPage; error?: true };

export default function DirectoryImportsPage() {
  const [days, setDays] = useState("7");
  const [page, setPage] = useState(1);
  const [anchor, setAnchor] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<Load | null>(null);
  const key = `${days}/${page}/${attempt}/${anchor ?? ""}`;
  const current = load?.key === key ? load : null;
  useEffect(() => {
    let active = true;
    const query = new URLSearchParams({ days, page: String(page) });
    if (anchor) query.set("as_of", anchor);
    http<SummaryPage>(`/admin/audit/reports/directory-imports?${query}`).then(
      (data) => { if (active) setLoad({ key, data }); },
      () => { if (active) setLoad({ key, error: true }); },
    );
    return () => { active = false; };
  }, [days, page, key, anchor]);

  return (
    <>
      <PageHeader title="Directory imports" />
      <p className="mb-4 text-sm text-muted-foreground">
        Recorded completed runs only. Interrupted imports without an audit summary are not shown.
        Counts describe the import, not current account status. Invitations requested does not mean delivered.
      </p>
      <div className="mb-4 flex flex-wrap items-center gap-4">
        <label className="flex items-center gap-2 text-sm">Date range
          <select className={fieldClass} value={days} onChange={(event) => { setDays(event.target.value); setAnchor(null); setPage(1); }}>
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
          </select>
        </label>
        <Link className="text-sm underline" href="/admin/audit?action=USERS_IMPORTED">View import summaries in System Log</Link>
      </div>
      {!current && <p role="status">Loading import summaries…</p>}
      {current?.error && <div role="alert">Could not load import summaries. <Button onClick={() => { setAnchor(null); setPage(1); setAttempt((n) => n + 1); }}>Retry</Button></div>}
      {current?.data && (current.data.items.length ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Recorded directory import summaries</caption>
            <thead><tr>{["Completed (UTC)", "Processed", "Created", "Not created", "Invitations requested"].map((column) =>
              <th key={column} scope="col" className={th}>{column}</th>)}</tr></thead>
            <tbody>{current.data.items.map(({ id, timestamp, counts }) => (
              <tr key={id}>
                <td className={td}><time dateTime={timestamp}>{new Date(timestamp).toISOString().slice(0, 19).replace("T", " ")}</time></td>
                {counts ? <><td className={td}>{counts.processed}</td><td className={td}>{counts.created}</td>
                  <td className={td}>{counts.not_created}</td><td className={td}>{counts.invitations_requested ? "Yes" : "No"}</td></>
                  : <td className={td} colSpan={4}>Counts unavailable for this run</td>}
              </tr>
            ))}</tbody>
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
