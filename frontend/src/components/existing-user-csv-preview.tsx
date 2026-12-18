"use client";

import { useRef, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ApiError, http } from "@/lib/http";

type PreviewRow = {
  line: number;
  status: "proposed" | "unchanged" | "unavailable";
  errors: string[];
  profile_changes: ("first_name" | "last_name")[];
  group_additions: string[];
};
type Preview = { total: number; results: PreviewRow[] };
const rowStatus: Record<PreviewRow["status"], string> = {
  proposed: "Proposed update",
  unchanged: "No changes proposed",
  unavailable: "Unavailable",
};

export function ExistingUserCsvPreview({ onClose }: { onClose: () => void }) {
  const [csv, setCsv] = useState("");
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const generation = useRef(0);
  const running = useRef(false);

  async function selectFile(input: HTMLInputElement) {
    const file = input.files?.[0];
    const current = ++generation.current;
    running.current = false;
    setCsv("");
    setPreview(null);
    setError("");
    setBusy(false);
    setReading(!!file);
    if (!file) return;
    try {
      const text = await file.text();
      if (generation.current === current) setCsv(text);
    } catch {
      if (generation.current === current) {
        input.value = "";
        setError("Could not read the CSV file. Choose it again or select another file.");
      }
    } finally {
      if (generation.current === current) setReading(false);
    }
  }

  async function check() {
    if (!csv || reading || running.current) return;
    const current = generation.current;
    running.current = true;
    setBusy(true);
    setError("");
    setPreview(null);
    try {
      const result = await http<Preview>("/admin/users/update-preview", { method: "POST", body: { csv } });
      if (generation.current === current) setPreview(result);
    } catch (e) {
      if (generation.current === current) {
        const detail = e instanceof ApiError && e.status === 422 ? e.message : "";
        if (detail === "A CSV with an id, email, or username column and at least one row is required.") {
          setError("Include an id, email, or username column and at least one data row. You can also start with Users > Export CSV.");
        } else if (detail === "A CSV with an exported id column and at least one row is required.") {
          setError("This server needs an exported id column and at least one data row. Start with Users > Export CSV and keep the id column unchanged.");
        } else {
          setError("Could not generate a preview. Check the CSV headings and row limit, then try again.");
        }
      }
    } finally {
      if (generation.current === current) {
        running.current = false;
        setBusy(false);
      }
    }
  }

  const proposed = preview?.results.filter((row) => row.status === "proposed").length ?? 0;
  const unchanged = preview?.results.filter((row) => row.status === "unchanged").length ?? 0;
  const unavailable = preview?.results.filter((row) => row.status === "unavailable").length ?? 0;

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Include <code>id</code>, <code>email</code>, or <code>username</code> for each existing user. You can use your own CSV or start with <b>Users &gt; Export CSV</b>.
        If you include more than one identifier, they must all match the same user. Rows with mismatching identifiers are skipped.
        Keep only the rows you want to preview (up to 500) and the edit columns you need:{" "}<code>first_name</code>, <code>last_name</code>, or <code>groups</code>.
        In <code>groups</code>, list only the groups you want to add, separated by semicolons. Blank fields stay unchanged.
        The preview shows which name fields would change and eligible regular-group additions. It does not apply anything.
      </p>
      <label className="flex flex-col gap-1 text-sm font-medium">
        Existing-user CSV file
        <input type="file" accept=".csv,text/csv" onChange={(event) => selectFile(event.currentTarget)} />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={!csv || reading || busy} onClick={check}>Check for proposed updates</Button>
        <Button type="button" variant="ghost" onClick={onClose}>Close</Button>
      </div>
      {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
      <p role="status" aria-atomic="true" className="text-sm">
        {reading ? "Reading CSV…" : busy ? "Checking for proposed updates…" : preview
          ? `${preview.total} rows checked: ${proposed} proposed, ${unchanged} unchanged, ${unavailable} unavailable. No changes were made.` : ""}
      </p>
      {preview && preview.results.length > 0 && (
        <ol aria-label="CSV preview rows" className="divide-y rounded border">
          {preview.results.map((row) => (
            <li key={row.line} className="space-y-1 p-3 text-sm">
              <p className="font-medium">Line {row.line}: {rowStatus[row.status]}</p>
              {row.status === "proposed" && (
                <ul className="list-disc space-y-1 break-words pl-5">
                  {row.profile_changes.includes("first_name") && <li>First name would change</li>}
                  {row.profile_changes.includes("last_name") && <li>Last name would change</li>}
                  {row.group_additions.length > 0 && <li>Groups to add: {row.group_additions.join(", ")}</li>}
                </ul>
              )}
              {row.errors.length > 0 && <p className="text-muted-foreground">{row.errors.join(" ")}</p>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
