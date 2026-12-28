"use client";

import { useRef, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ApiError, http } from "@/lib/http";
import { cn } from "@/lib/utils";

type RowStatus = "create" | "update" | "unchanged" | "unavailable";
type Row = { line: number; status: RowStatus; errors?: string[]; profile_changes: string[]; group_additions: string[] };
type Preview = { total: number; plan_id: string; results: Row[] };
type Receipt = { import_id: string; results: { line: number; status: "created" | "updated" }[] };
export type MixedApplyStatus = "idle" | "applying" | "uncertain";

export function MixedImportWarning({ onAcknowledge }: { onAcknowledge: () => void }) {
  return (
    <div className="space-y-2">
      <Alert variant="destructive" role="alert">
        <AlertDescription>Ifora could not confirm the mixed import outcome. Check the directory or a recorded receipt before trying again. Do not apply the same rows without a fresh preview.</AlertDescription>
      </Alert>
      <Button type="button" variant="outline" onClick={onAcknowledge}>I checked the directory</Button>
    </div>
  );
}

const ROW_LABELS: Record<RowStatus, string> = { create: "Create", update: "Update", unchanged: "Unchanged", unavailable: "Needs attention" };
const ROW_ACCENT: Record<RowStatus, string> = { create: "border-l-primary", update: "border-l-good", unchanged: "border-l-muted-foreground", unavailable: "border-l-bad" };
const ROW_COUNT_COLOR: Record<RowStatus, string> = { create: "text-primary", update: "text-good", unchanged: "text-muted-foreground", unavailable: "text-bad" };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function isLine(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 2;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function isPreview(value: unknown): value is Preview {
  if (!isObject(value) || typeof value.plan_id !== "string" || !value.plan_id
      || !Array.isArray(value.results) || value.results.length !== value.total) return false;
  const lines = new Set<number>();
  return value.results.every((row: unknown) => {
    if (!isObject(row) || !isLine(row.line) || lines.has(row.line)
        || typeof row.status !== "string" || !["create", "update", "unchanged", "unavailable"].includes(row.status)
        || (row.errors !== undefined && !isStringArray(row.errors))
        || !isStringArray(row.profile_changes) || !isStringArray(row.group_additions)) return false;
    lines.add(row.line);
    return true;
  });
}

function isReceipt(value: unknown, expected: Map<number, "created" | "updated">): value is Receipt {
  if (!isObject(value) || typeof value.import_id !== "string" || !value.import_id
      || !Array.isArray(value.results) || value.results.length !== expected.size) return false;
  const lines = new Set<number>();
  return value.results.every((row: unknown) => {
    if (!isObject(row) || !isLine(row.line) || lines.has(row.line)
        || !expected.has(row.line) || expected.get(row.line) !== row.status) return false;
    lines.add(row.line);
    return true;
  });
}

export function MixedUserCsvImport({ onClose, onImported, applyStatus, onApplyStatus }: {
  onClose: () => void;
  onImported: () => void;
  applyStatus: MixedApplyStatus;
  onApplyStatus: (status: MixedApplyStatus) => void;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const checking = useRef(false);
  const applying = useRef(false);
  const [csv, setCsv] = useState("");
  const [phase, setPhase] = useState<"idle" | "reading" | "previewing" | "applying">("idle");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const [allowCreate, setAllowCreate] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const uncertain = applyStatus === "uncertain";
  const [error, setError] = useState("");

  function clearReview() {
    setPreview(null);
    setSelected(new Set());
    setAllowCreate(false);
    setConfirmed(false);
  }

  async function pick(input: HTMLInputElement) {
    if (applying.current || uncertain) return;
    const current = ++generation.current;
    checking.current = false;
    clearReview();
    setReceipt(null);
    setError("");
    setCsv("");
    const file = input.files?.[0];
    setPhase(file ? "reading" : "idle");
    if (!file) return;
    try {
      const value = await file.text();
      if (generation.current === current) setCsv(value);
    } catch {
      if (generation.current === current) {
        input.value = "";
        setError("Could not read the CSV file. Choose it again or select another file.");
      }
    } finally {
      if (generation.current === current) setPhase("idle");
    }
  }

  async function check() {
    if (!csv || phase === "reading" || checking.current || applying.current || uncertain) return;
    const current = generation.current;
    checking.current = true;
    clearReview();
    setError("");
    setReceipt(null);
    setPhase("previewing");
    try {
      const response = await http<unknown>("/admin/users/mixed-import/preview", { method: "POST", body: { csv } });
      if (generation.current === current) {
        if (!isPreview(response)) throw new Error("Unrecognized preview");
        setPreview(response);
      }
    } catch {
      if (generation.current === current) setError("Could not build a mixed preview. Check the CSV headings and try again.");
    } finally {
      if (generation.current === current) {
        checking.current = false;
        setPhase("idle");
      }
    }
  }

  const chosen = preview?.results.filter((row) => selected.has(row.line) && (
    row.status === "update" || (row.status === "create" && allowCreate)
  )) ?? [];
  const chosenCreates = chosen.filter((row) => row.status === "create").length;

  function updateSelection(line: number, checked: boolean) {
    setConfirmed(false);
    setSelected((previous) => {
      const next = new Set(previous);
      if (checked) next.add(line); else next.delete(line);
      return next;
    });
  }

  function allowNewUsers(allowed: boolean) {
    setConfirmed(false);
    setAllowCreate(allowed);
    if (!allowed) {
      const createLines = new Set(preview?.results.filter((row) => row.status === "create").map((row) => row.line));
      setSelected((previous) => new Set([...previous].filter((line) => !createLines.has(line))));
    }
  }

  async function apply() {
    if (!preview || !confirmed || !chosen.length || applying.current || checking.current || uncertain) return;
    applying.current = true;
    onApplyStatus("applying");
    setPhase("applying");
    setError("");
    const expected = new Map<number, "created" | "updated">(
      chosen.map(({ line, status }) => [line, status === "create" ? "created" : "updated"]),
    );
    const body = { csv, plan_id: preview.plan_id, selected_lines: [...expected.keys()], allow_create: chosenCreates > 0 };
    // A submitted plan is never reused, including after an interrupted/malformed reply.
    clearReview();
    let accepted = false;
    let nextStatus: MixedApplyStatus = "idle";
    try {
      const response = await http<unknown>("/admin/users/mixed-import/apply", { method: "POST", body });
      if (!isReceipt(response, expected)) throw new Error("Unverified receipt");
      setReceipt(response);
      setCsv("");
      if (fileInput.current) fileInput.current.value = "";
      accepted = true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.message === "The approved preview is no longer current. Check the file again.") {
        setError("The preview expired or the directory changed. This plan was not applied. Check the file again to review a fresh plan.");
      } else {
        nextStatus = "uncertain";
        setCsv("");
        if (fileInput.current) fileInput.current.value = "";
      }
    } finally {
      applying.current = false;
      onApplyStatus(nextStatus);
      setPhase("idle");
    }
    if (accepted) onImported();
  }

  const count = (status: RowStatus) => preview?.results.filter((row) => row.status === status).length ?? 0;
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Preview a CSV before choosing which rows to apply. Use an existing user’s ID, email or username for updates.
        To create a user, provide a first name, last name, unused email, and unused username. New users are staged without invitations.
        Rows that need attention or are unchanged cannot be applied.
        This import never removes groups or deactivates users.
      </p>
      <div className="space-y-3 rounded-lg border bg-background p-3 sm:p-4">
        <label className="flex min-w-0 flex-col gap-2 text-sm font-medium">
          Mixed users CSV file
          <input ref={fileInput} type="file" accept=".csv,text/csv" className="w-full min-w-0 max-w-full rounded-md border border-muted-foreground bg-card p-1 text-sm font-normal file:mr-3 file:rounded file:border-0 file:bg-muted file:px-3 file:py-2 file:font-medium file:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-50" disabled={phase === "applying" || uncertain} onChange={(event) => pick(event.currentTarget)} />
        </label>
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={!csv || phase !== "idle" || uncertain} onClick={check}>Preview CSV</Button>
          <Button type="button" variant="ghost" disabled={phase === "applying"} onClick={onClose}>Close</Button>
        </div>
      </div>
      {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
      <p role="status" aria-atomic="true" className={cn("text-sm", (phase !== "idle" || preview || receipt) && "rounded-lg border bg-muted/40 px-3 py-2 font-medium")}>
        {phase === "reading" ? "Reading CSV…" : phase === "previewing" ? "Previewing CSV…" : phase === "applying" ? "Applying selected rows…" : receipt
          ? `Import committed: ${receipt.results.filter((row) => row.status === "created").length} created, ${receipt.results.filter((row) => row.status === "updated").length} updated.`
          : preview ? `${preview.total} rows: ${count("create")} create, ${count("update")} update, ${count("unchanged")} unchanged, ${count("unavailable")} need attention. No changes were made.` : ""}
      </p>
      {receipt && <ul aria-label="Committed CSV rows" className="divide-y overflow-hidden rounded-lg border">
        {receipt.results.map((row) => <li key={row.line} className="border-l-4 border-l-good p-3 text-sm font-medium">Line {row.line}: {row.status === "created" ? "Created" : "Updated"}</li>)}
      </ul>}
      {preview && (
        <fieldset className="min-w-0 space-y-3">
          <legend className="mb-2 text-sm font-semibold">Choose rows to apply</legend>
          <div aria-hidden="true" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {(["create", "update", "unchanged", "unavailable"] as const).map((status) => (
              <div key={status} className="min-w-0 rounded-md border bg-card p-2.5">
                <div className={cn("text-xl font-semibold tabular-nums", ROW_COUNT_COLOR[status])}>{count(status)}</div>
                <div className="text-xs font-medium text-muted-foreground">{ROW_LABELS[status]}</div>
              </div>
            ))}
          </div>
          {count("create") > 0 && <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={allowCreate} onChange={(e) => allowNewUsers(e.target.checked)} />
            Allow selected new users to be created as staged, without invitations
          </label>}
          <ol aria-label="Mixed CSV preview rows" className="divide-y overflow-hidden rounded-lg border">
            {preview.results.map((row) => (
              <li key={row.line} className={cn("space-y-1 border-l-4 p-3 text-sm", ROW_ACCENT[row.status], selected.has(row.line) && "bg-selected")}>
                {row.status === "create" || row.status === "update" ? <label className="flex items-start gap-2 font-medium">
                  <input type="checkbox" className="mt-1" checked={selected.has(row.line)} disabled={row.status === "create" && !allowCreate} onChange={(e) => updateSelection(row.line, e.target.checked)} />
                  Line {row.line}: {ROW_LABELS[row.status]}
                </label> : <p className="font-medium">Line {row.line}: {ROW_LABELS[row.status]}</p>}
                {row.status === "unavailable" && <p className="text-muted-foreground">{
                  row.errors?.includes("Group additions are unavailable in mixed import. Use the separately reviewed group tools.")
                    ? "This row will be skipped. Use the group tools to review and add memberships separately."
                    : row.errors?.includes("A new user needs valid names and both an explicit email and username that are not in use.")
                      ? "This row will be skipped. Add a first name, last name, unused email, and unused username to create this user."
                      : "This row will be skipped. Check its identifiers, required fields and requested changes."
                }</p>}
                {(row.status === "create" || row.status === "update") && <ul className="list-disc space-y-1 break-words pl-5">
                  {row.profile_changes.includes("first_name") && <li>First name would change</li>}
                  {row.profile_changes.includes("last_name") && <li>Last name would change</li>}
                  {row.group_additions.length > 0 && <li>Groups to add: {row.group_additions.join(", ")}</li>}
                </ul>}
              </li>
            ))}
          </ol>
          <div className="flex flex-col gap-3 rounded-lg border bg-muted/40 p-3 sm:flex-row sm:items-center sm:justify-between">
            <label className="flex min-w-0 items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1 shrink-0" checked={confirmed} disabled={!chosen.length} onChange={(e) => setConfirmed(e.target.checked)} />
              I reviewed the selected rows and want to apply {chosenCreates} creates and {chosen.length - chosenCreates} updates
            </label>
            <Button className="w-full shrink-0 sm:w-auto" type="button" disabled={!confirmed || !chosen.length} onClick={apply}>Apply selected rows</Button>
          </div>
        </fieldset>
      )}
    </div>
  );
}
