"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Download, Star, X } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { PageHeader, Pager, selectFieldClass, fmt, td, th } from "@/components/bits";
import { API_URL } from "@/lib/api";
import { http, pageQs, qs, type Page } from "@/lib/http";
import type { AuditEvent } from "@/lib/types";

const PAGE_SIZE = 25;
const RANGES: [string, string, number | null][] = [["any", "Any time", null], ["1h", "Last hour", 3600e3], ["24h", "Last 24 hours", 864e5], ["7d", "Last 7 days", 6048e5], ["30d", "Last 30 days", 2592e6]];
type Filters = { q: string; action: string; range: string; target_type: string; target_id: string };
const EMPTY: Filters = { q: "", action: "", range: "any", target_type: "", target_id: "" };
const SAVED_KEY = "idf.audit.saved";

type ExactRange = { since: string; until: string };

function utcInstant(input: string): string | null {
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(input.trim());
  if (!match || match[1].startsWith("0000-")) return null;
  const [, date, time, seconds = "00", millis = ""] = match;
  const timestamp = `${date}T${time}:${seconds}.${millis.padEnd(3, "0")}Z`;
  const ms = Date.parse(timestamp);
  return Number.isFinite(ms) && new Date(ms).toISOString() === timestamp ? timestamp : null;
}

function params(f: Filters, exact: ExactRange | null) {
  const common = { q: f.q, action: f.action, target_type: f.target_type, target_id: f.target_id };
  if (exact) return { ...common, ...exact };
  const ms = RANGES.find((r) => r[0] === f.range)?.[2];
  return { ...common, since: ms ? new Date(Date.now() - ms).toISOString() : "" };
}

function loadSaved(): Record<string, Filters> {
  try { return JSON.parse(localStorage.getItem(SAVED_KEY) || "{}"); } catch { return {}; }
}

function SaveFilterDialog({ onSave, onClose }: { onSave: (name: string) => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const title = useId();
  const input = useId();
  const description = useId();
  const [name, setName] = useState("");
  useEffect(() => { const dialog = ref.current; dialog?.showModal(); return () => dialog?.close(); }, []);

  return <dialog ref={ref} aria-labelledby={title} aria-describedby={description}
    onCancel={(event) => { event.preventDefault(); ref.current?.close(); onClose(); }}
    className="m-auto w-[min(28rem,calc(100%_-_2rem))] rounded-xl border bg-background p-0 text-foreground shadow-xl backdrop:bg-black/40">
    <form className="space-y-4 p-6" onSubmit={(event) => { event.preventDefault(); if (name.trim()) { ref.current?.close(); onSave(name.trim()); } }}>
      <div>
        <h2 id={title} className="text-lg font-semibold">Save filter</h2>
        <p id={description} className="mt-1 text-sm text-muted-foreground">Save the current System Log filters in this browser.</p>
      </div>
      <div className="space-y-2">
        <label htmlFor={input} className="text-sm font-medium">Filter name</label>
        <Input id={input} autoFocus required value={name} onChange={(event) => setName(event.target.value)} />
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={() => { ref.current?.close(); onClose(); }}>Cancel</Button>
        <Button type="submit" disabled={!name.trim()}>Save filter</Button>
      </div>
    </form>
  </dialog>;
}

export default function AuditPage() {
  const [result, setResult] = useState<{ key: string; data: Page<AuditEvent> } | null>(null);
  const [actions, setActions] = useState<string[]>([]);
  const [f, setF] = useState<Filters>(EMPTY);
  const [page, setPage] = useState(1);
  const [exact, setExact] = useState<ExactRange | null>(null);
  const [editingRange, setEditingRange] = useState(false);
  const [draftFrom, setDraftFrom] = useState("");
  const [draftThrough, setDraftThrough] = useState("");
  const [rangeError, setRangeError] = useState<string | null>(null);
  const timeRangeSelect = useRef<HTMLSelectElement>(null);
  const rangeHint = useId();
  const rangeMessage = useId();
  const [open, setOpen] = useState<AuditEvent | null>(null);
  const [saved, setSaved] = useState<Record<string, Filters>>({});
  const [namingFilter, setNamingFilter] = useState(false);
  const saveFilterButton = useRef<HTMLButtonElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    http<{ items: string[] }>("/admin/audit/actions").then((r) => setActions(r.items)).catch(() => {});
    setSaved(loadSaved());
    const sp = new URLSearchParams(window.location.search);
    setF((p) => ({ ...p, action: sp.get("action") ?? "", target_type: sp.get("target_type") ?? "", target_id: sp.get("target_id") ?? "" }));
  }, []);

  const resultKey = JSON.stringify([f, exact, page]);
  const data = result?.key === resultKey ? result.data : null;
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      setError(null);
      http<Page<AuditEvent>>(`/admin/audit${qs({ ...params(f, exact), ...pageQs(page, PAGE_SIZE) })}`).then(
        (loaded) => { if (current) setResult({ key: resultKey, data: loaded }); },
        (failure) => { if (current) setError(failure.message); },
      );
    }, 250);
    return () => { current = false; clearTimeout(timer); };
  }, [f, exact, page, resultKey]);

  const set = (p: Partial<Filters>) => { setF((x) => ({ ...x, ...p })); setPage(1); };

  function clearCustom() {
    if (exact) setPage(1);
    setExact(null);
    setEditingRange(false);
    setDraftFrom("");
    setDraftThrough("");
    setRangeError(null);
  }

  function applyCustom() {
    const since = utcInstant(draftFrom);
    const until = utcInstant(draftThrough);
    if (!since || !until) {
      setRangeError("Enter two valid UTC dates and times in the format shown.");
      return;
    }
    if (since > until) {
      setRangeError("From UTC must not be later than Through UTC.");
      return;
    }
    setRangeError(null);
    setExact((previous) => previous?.since === since && previous.until === until ? previous : { since, until });
    setPage(1);
  }

  async function exportCsv() {
    setNote(null);
    try {
      const res = await fetch(`${API_URL}/api/v1/admin/audit/export${qs(params(f, exact))}`, { credentials: "include" });
      if (!res.ok) throw new Error(`Export failed (${res.status})`);
      const blob = await res.blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "audit-log.csv";
      a.click();
      URL.revokeObjectURL(a.href);
      if (res.headers.get("X-Truncated") === "true") setNote("The export holds the newest 10,000 matching events; narrow the filters to get the rest.");
    } catch (e) { setError(e instanceof Error ? e.message : "Export failed"); }
  }

  function closeSaveFilter() {
    setNamingFilter(false);
    saveFilterButton.current?.focus();
  }

  function saveFilter(name: string) {
    if (exact) return;
    const next = { ...loadSaved(), [name.trim().slice(0, 60)]: f };
    try { localStorage.setItem(SAVED_KEY, JSON.stringify(next)); } catch { /* storage may be unavailable */ }
    setSaved(next);
    closeSaveFilter();
  }
  function dropFilter(name: string) {
    const next = { ...loadSaved() }; delete next[name];
    try { localStorage.setItem(SAVED_KEY, JSON.stringify(next)); } catch { /* ignore */ }
    setSaved(next);
  }

  const active = exact !== null || JSON.stringify(f) !== JSON.stringify(EMPTY);

  return (
    <div>
      <PageHeader title="System log">
        <Button variant="outline" size="sm" onClick={exportCsv} data-testid="audit-export"><Download className="mr-1 h-4 w-4" /> Export CSV</Button>
      </PageHeader>

      <Card className="mb-4" data-testid="audit-filters">
        <CardContent className="space-y-4 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-medium">Filter events</h2>
            <div className="flex flex-wrap items-center gap-2">
              {active && <Button variant="ghost" size="sm" onClick={() => { clearCustom(); setF(EMPTY); setPage(1); }}>Clear</Button>}
              {active && !exact && <Button ref={saveFilterButton} variant="outline" size="sm" onClick={() => setNamingFilter(true)} data-testid="audit-save-filter"><Star className="mr-1 h-4 w-4" /> Save filter</Button>}
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)]">
            <label className="min-w-0 space-y-1 text-sm font-medium sm:col-span-2 xl:col-span-1">Search events
              <Input aria-label="Search events" placeholder="Search action, actor, IP, details…" value={f.q} onChange={(e) => set({ q: e.target.value })} />
            </label>
            <label className="min-w-0 space-y-1 text-sm font-medium">Action
              <select aria-label="Filter by action" className={selectFieldClass} value={f.action} onChange={(e) => set({ action: e.target.value })}>
                <option value="">All actions</option>
                {actions.map((a) => <option key={a} value={a}>{a}</option>)}
              </select>
            </label>
            <label className="min-w-0 space-y-1 text-sm font-medium">Time range
              <select ref={timeRangeSelect} aria-label="Time range" className={selectFieldClass} value={editingRange ? "custom" : f.range} onChange={(e) => {
                if (e.target.value === "custom") setEditingRange(true);
                else { clearCustom(); set({ range: e.target.value }); }
              }}>
                {RANGES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                <option value="custom">Custom time range (UTC)</option>
              </select>
            </label>
          </div>
          {editingRange && (
            <form className="rounded-lg border bg-muted/20 p-4" onSubmit={(event) => { event.preventDefault(); applyCustom(); }}>
              <fieldset className="space-y-3" aria-describedby={rangeHint}>
                <legend className="font-medium">Custom time range</legend>
                <p id={rangeHint} className="text-sm text-muted-foreground">
                  Enter UTC dates and times as YYYY-MM-DD HH:mm, with optional seconds and milliseconds (for example, 2026-12-17 14:30:25.123).
                  Both boundaries are inclusive. Editing these fields does not change the log until you apply them.
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-1 text-sm font-medium">From UTC
                    <Input type="text" placeholder="YYYY-MM-DD HH:mm" autoComplete="off" value={draftFrom}
                      aria-invalid={rangeError !== null} aria-describedby={rangeError ? `${rangeHint} ${rangeMessage}` : rangeHint}
                      onChange={(event) => { setDraftFrom(event.target.value); setRangeError(null); }} />
                  </label>
                  <label className="space-y-1 text-sm font-medium">Through UTC
                    <Input type="text" placeholder="YYYY-MM-DD HH:mm" autoComplete="off" value={draftThrough}
                      aria-invalid={rangeError !== null} aria-describedby={rangeError ? `${rangeHint} ${rangeMessage}` : rangeHint}
                      onChange={(event) => { setDraftThrough(event.target.value); setRangeError(null); }} />
                  </label>
                </div>
                {rangeError && <p id={rangeMessage} role="alert" className="text-sm text-destructive">{rangeError}</p>}
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" type="submit">Apply range</Button>
                  <Button size="sm" type="button" variant="outline" onClick={() => { clearCustom(); timeRangeSelect.current?.focus(); }}>Clear custom range</Button>
                </div>
                {!exact && <p className="text-sm text-muted-foreground">Current window: {RANGES.find(([key]) => key === f.range)?.[1] ?? "Any time"}.</p>}
              </fieldset>
            </form>
          )}
          {exact && <div className="rounded-lg border bg-muted/20 space-y-1 p-3 text-sm">
            <p role="status" className="break-words">Applied UTC range (inclusive): <time dateTime={exact.since}>{exact.since}</time> through <time dateTime={exact.until}>{exact.until}</time>.</p>
            <p className="text-muted-foreground">Event timestamps still use your display time zone. Custom ranges aren’t saved; clear the custom range to save the other filters.</p>
          </div>}
          {namingFilter && !exact && <SaveFilterDialog onSave={saveFilter} onClose={closeSaveFilter} />}
          {(f.target_type || f.target_id) && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/20 px-3 py-2 text-sm">
              <p className="min-w-0 break-words text-muted-foreground">Showing events for {f.target_type || "target"} #{f.target_id}.</p>
              <button className="rounded px-1 underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => set({ target_type: "", target_id: "" })}>Remove</button>
            </div>
          )}
          {Object.keys(saved).length > 0 && (
            <div className="space-y-2 border-t pt-3 text-sm" data-testid="audit-saved">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className="font-medium">Saved filters</span>
                <span className="text-xs text-muted-foreground">(kept in this browser only)</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {Object.entries(saved).map(([name, sf]) => (
                  <span key={name} className="inline-flex max-w-full min-w-0 items-stretch rounded-lg border">
                    <button className="min-w-0 break-words rounded-l-lg px-3 py-1.5 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => { clearCustom(); setF({ ...EMPTY, ...sf }); setPage(1); }}>{name}</button>
                    <button aria-label={`Delete saved filter ${name}`} className="shrink-0 rounded-r-lg border-l px-2.5 py-1.5 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => dropFilter(name)}><X className="h-3 w-3" /></button>
                  </span>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {error && <Alert variant="destructive" className="mb-4"><AlertDescription>{error}</AlertDescription></Alert>}
      {note && <Alert className="mb-4" role="status"><AlertDescription>{note}</AlertDescription></Alert>}
      {!data && !error && <p role="status" className="mb-3 text-sm text-muted-foreground">Loading events…</p>}
      <Card>
        <p className="border-b px-3 py-2 text-xs text-muted-foreground sm:hidden">Scroll horizontally to view all columns.</p>
        <CardContent role="region" aria-label="System log events" tabIndex={0} className="overflow-x-auto rounded-xl p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <table className="w-full" data-testid="audit-table">
            <thead className="border-b">
              <tr><th className={th}>When</th><th className={th}>Actor</th><th className={th}>Action</th><th className={th}>Target</th><th className={th}>IP</th></tr>
            </thead>
            <tbody>
              {data?.Resources.map((e) => (
                <tr key={e.id} className="cursor-pointer border-b align-top last:border-0 hover:bg-accent/30" onClick={() => setOpen(e)}>
                  <td className={td}>{fmt(e.timestamp)}</td>
                  <td className={td}>{e.actor_email ?? (e.actor_id ? `#${e.actor_id}` : "system")}</td>
                  <td className={td}><button className="font-medium underline-offset-4 hover:underline" data-testid={`audit-open-${e.id}`} onClick={(ev) => { ev.stopPropagation(); setOpen(e); }}>{e.action}</button></td>
                  <td className={td}>{e.target_type ? `${e.target_type} #${e.target_id ?? ""}` : "—"}</td>
                  <td className={td}>{e.actor_ip_address ?? "—"}</td>
                </tr>
              ))}
              {data && data.Resources.length === 0 && <tr><td className={td} colSpan={5}>No events match.</td></tr>}
            </tbody>
          </table>
        </CardContent>
      </Card>
      {data && <Pager page={page} pageSize={PAGE_SIZE} total={data.totalResults} onPage={setPage} />}

      {open && (
        <div className="fixed inset-0 z-40 flex justify-end bg-black/30" onClick={() => setOpen(null)}>
          <aside role="dialog" aria-modal="true" aria-label="Event details" data-testid="audit-drawer" className="h-full w-full max-w-md overflow-y-auto border-l bg-background p-6 shadow-xl"
            onClick={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === "Escape") setOpen(null); }}>
            <div className="mb-4 flex items-start justify-between gap-2">
              <h2 className="text-lg font-semibold">{open.action}</h2>
              <Button variant="ghost" size="sm" autoFocus aria-label="Close details" onClick={() => setOpen(null)}><X className="h-4 w-4" /></Button>
            </div>
            <dl className="space-y-3 text-sm">
              {([["When", fmt(open.timestamp)], ["Actor", open.actor_email ?? (open.actor_id ? `#${open.actor_id}` : "system")], ["IP address", open.actor_ip_address ?? "—"],
                ["Target", open.target_type ? `${open.target_type} #${open.target_id ?? ""}` : "—"], ["Event ID", String(open.id)]] as const).map(([k, v]) => (
                <div key={k}><dt className="text-xs text-muted-foreground">{k}</dt><dd className="break-words">{v}</dd></div>
              ))}
              <div><dt className="text-xs text-muted-foreground">Details</dt>
                <dd><pre className="mt-1 max-h-96 overflow-auto rounded-md bg-muted p-3 text-xs" data-testid="audit-drawer-json">{open.metadata ? JSON.stringify(open.metadata, null, 2) : "No additional details."}</pre></dd></div>
            </dl>
            {open.target_type && open.target_id && (
              <Button className="mt-4" variant="outline" size="sm" onClick={() => { set({ target_type: open.target_type!, target_id: open.target_id!, q: "", action: "" }); setOpen(null); }}>Show events for this target</Button>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}
