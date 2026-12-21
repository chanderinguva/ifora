"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError, http } from "@/lib/http";

const LABELS = {
  eligible: "Eligible to add",
  already_member: "Already a member",
  unavailable: "Needs attention",
} as const;
const STATUSES = Object.keys(LABELS) as (keyof typeof LABELS)[];
type Row = { line: number; status: keyof typeof LABELS };
type Preview = { total: number; results: Row[] };
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

function project(value: unknown): Preview | null {
  if (!isRecord(value) || !Array.isArray(value.results) || value.total !== value.results.length || !value.results.length || value.results.length > 500) return null;
  const results: Row[] = [];
  let previous = 1;
  for (const row of value.results) {
    if (!isRecord(row) || typeof row.line !== "number" || !Number.isSafeInteger(row.line)
      || row.line <= previous || !STATUSES.includes(row.status as Row["status"])) return null;
    previous = row.line;
    results.push({ line: row.line, status: row.status as Row["status"] });
  }
  return { total: results.length, results };
}

export function GroupCsvPreview({ groupId }: { groupId: number }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const running = useRef(false);
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Preview | null>(null);
  const [error, setError] = useState("");
  useEffect(() => () => { generation.current += 1; }, []);

  function reset() {
    generation.current += 1;
    running.current = false;
    setBusy(false);
    setResult(null);
    setError("");
  }

  function toggle() {
    reset();
    setFile(null);
    if (open) trigger.current?.focus();
    setOpen(!open);
  }

  async function review() {
    if (!file || running.current) return;
    reset();
    const request = generation.current;
    running.current = true;
    setBusy(true);
    try {
      if (file.size > 8_000_000) {
        setError("The CSV is too large. Use a smaller file with up to 500 rows.");
        return;
      }
      const csv = await file.text();
      if (request !== generation.current) return;
      if (csv.length > 2_000_000) {
        setError("The CSV is too large. Use a smaller file with up to 500 rows.");
        return;
      }
      if (!csv.trim()) {
        setError("Choose a CSV containing a header and at least one row.");
        return;
      }
      const response = await http<unknown>(`/admin/groups/${groupId}/members/import-preview`, { method: "POST", body: { csv } });
      if (request !== generation.current) return;
      const preview = project(response);
      if (!preview) throw Error("Unrecognized preview response");
      setResult(preview);
    } catch (failure) {
      if (request !== generation.current) return;
      if (failure instanceof ApiError && [403, 404].includes(failure.status)) {
        setFile(null);
        if (input.current) input.current.value = "";
        setError("Group CSV preview is unavailable for this group. Refresh the group before trying again.");
      } else if (failure instanceof ApiError && failure.status === 422) {
        setError("Check that the CSV has 1 to 500 rows and uses only the id, email, or username columns.");
      } else {
        setError("Could not preview the CSV. Check the file or try again.");
      }
    } finally {
      if (request === generation.current) {
        running.current = false;
        setBusy(false);
      }
    }
  }

  return (
    <section aria-label="Group CSV membership preview" className="space-y-3 border-t pt-4">
      <Button type="button" ref={trigger} variant="outline" aria-expanded={open} aria-controls={id} onClick={toggle}>
        {open ? "Close group CSV preview" : "Preview group CSV"}
      </Button>
      <div id={id} hidden={!open} className={!open ? undefined : "space-y-3"}>
        {open && <>
          <p className="text-sm text-muted-foreground">
            Check a CSV against this group without changing membership. Include up to 500 rows and only columns named id, email, or username. Every supplied identifier in a row must match the same user.
          </p>
          <label className="block space-y-1 text-sm font-medium">
            Group CSV file
            <Input ref={input} type="file" accept=".csv,text/csv" className="w-full max-w-full" onChange={(event) => {
              reset();
              setFile(event.currentTarget.files?.[0] ?? null);
            }} />
          </label>
          <Button type="button" disabled={!file || busy} onClick={() => void review()}>Check group CSV</Button>
          <p role="status" className="text-sm text-muted-foreground">
            {busy ? "Checking group CSV…" : result ? `Checked ${result.total} ${result.total === 1 ? "row" : "rows"}. No membership changes made.` : ""}
          </p>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          {result && <>
            <dl className="grid gap-2 text-sm sm:grid-cols-3">
              {STATUSES.map((status) => (
                <div key={status} className="flex justify-between gap-2 rounded border p-2 sm:block">
                  <dt>{LABELS[status]}</dt>
                  <dd className="font-semibold">{result.results.filter((row) => row.status === status).length}</dd>
                </div>
              ))}
            </dl>
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Group CSV results by row</caption>
              <thead className="border-b"><tr><th scope="col" className="p-2">CSV row</th><th scope="col" className="p-2">Result</th></tr></thead>
              <tbody>{result.results.map((row) => <tr key={row.line} className="border-b"><th scope="row" className="p-2 font-normal">{row.line}</th><td className="p-2">{LABELS[row.status]}</td></tr>)}</tbody>
            </table>
          </>}
        </>}
      </div>
    </section>
  );
}
