"use client";

import { useEffect, useRef, useState } from "react";
import { Download, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { MixedImportWarning, MixedUserCsvImport, type MixedApplyStatus } from "@/components/mixed-user-csv-import";
import { ExistingUserCsvPreview } from "@/components/existing-user-csv-preview";
import { Badge, td, th } from "@/components/bits";
import { API_URL } from "@/lib/api";
import { ApiError, http, qs } from "@/lib/http";

type Row = { line: number; name: string; username: string; email: string; ok: boolean; created: boolean; errors: string[] };
const existingUserErrors = new Set([
  "email: already in use (existing users are not changed by import)",
  "username: already in use (existing users are not changed by import)",
]);
type Result = { dry_run: boolean; total: number; valid: number; invalid: number; created: number; results: Row[]; outcome: string; plan_id?: string };
type Columns = { columns: { name: string; required: boolean; help: string }[]; ignored_on_import: string[]; max_rows: number; email_configured: boolean };

async function download(path: string, fallback: string) {
  const res = await fetch(`${API_URL}/api/v1${path}`, { credentials: "include" });
  if (!res.ok) throw new Error((await res.json().catch(() => ({ detail: "Download failed" }))).detail ?? "Download failed");
  const blob = await res.blob();
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = fallback;
  a.click();
  URL.revokeObjectURL(a.href);
}

/** Export (honours the list's search and status filter), the import template, and the import dialog with a dry run first. */
export function UserCsvButtons({ q, status, onToggleImport, onError, importApplying = false }: { q: string; status: string; onToggleImport: () => void; onError: (m: string) => void; importApplying?: boolean }) {
  const run = (path: string, name: string) => download(path, name).catch((e) => onError(e.message));
  return (
    <>
      <Button variant="outline" data-testid="export-csv" onClick={() => run(`/admin/users/export.csv${qs({ q, status })}`, "users.csv")}><Download className="mr-1 h-4 w-4" /> Export CSV</Button>
      <Button variant="outline" data-testid="import-csv" disabled={importApplying} onClick={onToggleImport}><Upload className="mr-1 h-4 w-4" /> Import CSV</Button>
    </>
  );
}

export function ImportPanel({ onClose, onImported, onError, mixedStatus: pageMixedStatus, onMixedStatus }: {
  onClose: () => void;
  onImported: () => void;
  onError: (m: string) => void;
  mixedStatus?: MixedApplyStatus;
  onMixedStatus?: (status: MixedApplyStatus) => void;
}) {
  const template = () => download("/admin/users/import-template.csv", "users-import-template.csv").catch((e) => onError(e.message));
  const [mode, setMode] = useState<"create" | "preview" | "mixed">("create");
  const [localMixedStatus, setLocalMixedStatus] = useState<MixedApplyStatus>("idle");
  const mixedStatus = pageMixedStatus ?? localMixedStatus;
  const setMixedStatus = onMixedStatus ?? setLocalMixedStatus;
  const mixedBlocked = mixedStatus !== "idle";
  const [cols, setCols] = useState<Columns | null>(null);
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const fileSelection = useRef(0);
  const [reading, setReading] = useState(false);
  const [invite, setInvite] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { http<Columns>("/admin/users/import-columns").then(setCols).catch(() => {}); }, []);

  async function pick(input: HTMLInputElement) {
    const f = input.files?.[0];
    const selection = ++fileSelection.current;
    setResult(null); setError(""); setText("");
    setFileName(f?.name ?? "");
    setReading(!!f);
    if (!f) return;
    try {
      const csv = await f.text();
      if (selection === fileSelection.current) setText(csv);
    } catch {
      if (selection === fileSelection.current) {
        input.value = "";
        setError("Could not read this CSV file. Choose it again or select another file.");
      }
    } finally {
      if (selection === fileSelection.current) setReading(false);
    }
  }
  async function send(dry: boolean) {
    if (!dry && (!result?.dry_run || !result.plan_id)) return;
    const selection = fileSelection.current;
    setBusy(true); setError("");
    if (dry) setResult(null);
    try {
      const body = { csv: text, dry_run: dry, send_invite: invite, ...(!dry && { plan_id: result?.plan_id }) };
      const r = await http<Result>("/admin/users/import", { method: "POST", body });
      if (selection === fileSelection.current) {
        setResult(r);
        if (!dry && !r.dry_run && r.total > 0 && r.created === r.total && r.invalid === 0) {
          fileSelection.current++;
          setText("");
          // Keep fileName for the receipt, but reset the picker for the next import.
          if (fileInput.current) fileInput.current.value = "";
        }
      }
      if (!dry) onImported();
    } catch (e) {
      if (!dry && e instanceof ApiError && e.status === 409) setResult(null);
      setError(e instanceof Error ? e.message : "Import failed");
    } finally { setBusy(false); }
  }
  const failed = result?.results.filter((r) => !r.ok) ?? [];
  const existingRows = failed.filter((row) => row.errors.some((error) => existingUserErrors.has(error))).length;
  return (
    <Card className="mb-6" data-testid="import-panel">
      <CardHeader>
        <h2 className="text-base font-semibold text-card-foreground">Import users from CSV</h2>
        <div className="grid grid-cols-1 gap-2 pt-2 sm:grid-cols-3" role="group" aria-label="CSV mode">
          <Button type="button" size="sm" className="h-auto min-h-8 whitespace-normal py-2 text-center" variant={mode === "create" ? "default" : "outline"} aria-pressed={mode === "create"} disabled={busy || mixedBlocked} onClick={() => setMode("create")}>Create new users</Button>
          <Button type="button" size="sm" className="h-auto min-h-8 whitespace-normal py-2 text-center" variant={mode === "preview" ? "default" : "outline"} aria-pressed={mode === "preview"} disabled={busy || mixedBlocked} onClick={() => setMode("preview")}>Preview existing-user updates</Button>
          <Button type="button" size="sm" className="h-auto min-h-8 whitespace-normal py-2 text-center" variant={mode === "mixed" ? "default" : "outline"} aria-pressed={mode === "mixed"} disabled={busy || mixedBlocked} onClick={() => setMode("mixed")}>Create and update users</Button>
        </div>
      </CardHeader>
      {mixedStatus === "uncertain" && <CardContent>
        <MixedImportWarning onAcknowledge={() => setMixedStatus("idle")} />
      </CardContent>}
      <CardContent hidden={mode !== "create"} className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Required columns: first_name, last_name. Leave username and email empty to generate them from the naming convention. Existing users are never changed, and passwords and administrator rights cannot be imported.
          Up to {cols?.max_rows ?? 500} rows. <button type="button" className="underline underline-offset-4" onClick={template} data-testid="download-template">Download the template</button>.
        </p>
        <div className="grid gap-3 rounded-lg border bg-background p-3 sm:grid-cols-2 sm:items-center sm:p-4">
          <label className="flex min-w-0 flex-col gap-2 text-sm font-medium">
            CSV file
            <input ref={fileInput} type="file" accept=".csv,text/csv" aria-label="CSV file" data-testid="csv-file" className="w-full min-w-0 max-w-full rounded-md border border-muted-foreground bg-card p-1 text-sm font-normal file:mr-3 file:rounded file:border-0 file:bg-muted file:px-3 file:py-2 file:font-medium file:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-50" disabled={busy || mixedBlocked} onChange={(e) => pick(e.currentTarget)} />
          </label>
          <label className="flex min-w-0 items-start gap-2 text-sm">
            <input type="checkbox" checked={invite} disabled={!cols?.email_configured || busy || mixedBlocked} onChange={(e) => { setInvite(e.target.checked); setResult(null); setError(""); }} />
            Email each new user an invitation {!cols?.email_configured && "(email is not configured)"}
          </label>
        </div>
        {!invite && <p className="text-xs text-muted-foreground">Without invitations, new users are created as <b>staged</b>; invite them later from their page.</p>}
        {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
        <div className="flex flex-wrap gap-2">
          <Button disabled={!text || busy || reading || mixedBlocked} onClick={() => send(true)} data-testid="csv-check">{reading ? "Reading file…" : "Check file"}</Button>
          <Button disabled={!result?.dry_run || !result.plan_id || result.valid === 0 || busy || mixedBlocked} onClick={() => send(false)} data-testid="csv-import">
            {result?.dry_run && result.valid > 0 ? `Import ${result.valid} user${result.valid === 1 ? "" : "s"}` : "Import"}
          </Button>
          <Button variant="ghost" onClick={onClose}>Close</Button>
        </div>
        <div role="status" aria-atomic="true" className="sr-only">
          {result && (result.dry_run
            ? `CSV preview ready. ${result.valid} eligible, ${result.invalid} to skip. No users have been created yet.`
            : `CSV import result. ${result.created} created, ${result.invalid} with problems.`)}
        </div>
        {result && (
          <div data-testid="csv-result" className="space-y-2 rounded-lg border bg-background p-3 sm:p-4">
            <h3 className="text-sm font-semibold">{result.dry_run ? "Preview results" : "Import receipt"}</h3>
            <p className="text-sm">
              <span className="break-all font-medium">{fileName}</span>: {result.total} rows, <Badge tone="good">{result.dry_run ? `${result.valid} eligible in this preview` : `${result.created} created`}</Badge>{" "}
              {result.invalid > 0 && <Badge tone="bad">{result.invalid} {result.dry_run ? "to skip" : "with problems"}</Badge>}
              {!result.dry_run && ` (${result.outcome})`}
            </p>
            {result.dry_run && <p className="text-sm text-muted-foreground">No users have been created yet.</p>}
            {result.dry_run && existingRows > 0 && (
              <p className="text-sm text-muted-foreground">
                Rows matching existing users are intentionally skipped. To review updates for those users, start with <b>Users &gt; Export CSV</b> and select <b>Preview existing-user updates</b>.
              </p>
            )}
            {result.dry_run && failed.length > existingRows && (
              <p className="text-sm text-muted-foreground">{existingRows > 0 ? "For the other rows with problems," : "To include the rows listed below,"} fix them in the original CSV, choose the updated file, then select <b>Check file</b> again.</p>
            )}
            {!result.dry_run && result.created > 0 && failed.length > 0 && (
              <p className="text-sm text-muted-foreground">To retry, put only the rows listed below in a new CSV, fix their problems, then select <b>Check file</b>.</p>
            )}
            {failed.length > 0 && (
              <div className="max-h-64 overflow-auto rounded border">
                <table className="w-full"><thead className="border-b"><tr><th className={th}>Line</th><th className={th}>Row</th><th className={th}>Problem</th></tr></thead>
                  <tbody>{failed.map((r) => <tr key={r.line} className="border-b last:border-0"><td className={td}>{r.line}</td><td className={td}>{r.name || r.email || "(empty)"}</td><td className={td}>{r.errors.join("; ")}</td></tr>)}</tbody></table>
              </div>
            )}
          </div>
        )}
      </CardContent>
      {mode === "preview" && <CardContent><ExistingUserCsvPreview onClose={onClose} /></CardContent>}
      {mode === "mixed" && <CardContent><MixedUserCsvImport onClose={onClose} onImported={onImported} applyStatus={mixedStatus} onApplyStatus={setMixedStatus} /></CardContent>}
    </Card>
  );
}
