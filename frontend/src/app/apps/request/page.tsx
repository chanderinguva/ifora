"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge, PageHeader, selectFieldClass, fmt } from "@/components/bits";
import { AppIcon } from "@/components/app-icon";
import { useCurrentUser } from "@/components/auth-guard";
import { http } from "@/lib/http";

type Item = { id: number; name: string; description: string | null; has_icon: boolean; pending: boolean; reason_required: boolean; durations: number[] };
type Req = { id: number; application_id: number; application_name: string; reason: string | null; status: string; decision_note: string | null; created_at: string; decided_at: string | null;
  stage: number; stages_total: number; expires_at: string | null };
type CatalogStatus = "all" | "available" | "pending";
type CatalogLoad = "loading" | "ready" | "unavailable";
type Submitted = { id: number; requestId: number | null };
type Checklist = { ids: number[]; submitted: Submitted[]; pendingRemoved: number; unavailableRemoved: number };
const emptyChecklist: Checklist = { ids: [], submitted: [], pendingRemoved: 0, unavailableRemoved: 0 };

// Only a complete, current catalog can establish eligibility. A duplicate ID or
// malformed row must not become a selectable (or previously selected) app.
function validCatalog(value: unknown): value is Item[] {
  if (!Array.isArray(value)) return false;
  const seen = new Set<number>();
  return value.every((a: unknown) => {
    if (typeof a !== "object" || a === null) return false;
    const row = a as Partial<Item>;
    if (typeof row.id !== "number" || !Number.isSafeInteger(row.id) || row.id < 1 || seen.has(row.id)
      || typeof row.name !== "string" || (typeof row.description !== "string" && row.description !== null)
      || typeof row.has_icon !== "boolean" || typeof row.pending !== "boolean" || typeof row.reason_required !== "boolean"
      || !Array.isArray(row.durations) || row.durations.some((n) => !Number.isInteger(n) || n < 1 || n > 3650)
      || new Set(row.durations).size !== row.durations.length) return false;
    seen.add(row.id);
    return true;
  });
}

function validHistory(value: unknown): value is Req[] {
  if (!Array.isArray(value)) return false;
  const seen = new Set<number>();
  const nullableText = (x: unknown) => x === null || typeof x === "string";
  return value.every((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return false;
    const r = entry as Partial<Req>;
    if (typeof r.id !== "number" || !Number.isSafeInteger(r.id) || r.id < 1 || seen.has(r.id)
      || typeof r.application_id !== "number" || !Number.isSafeInteger(r.application_id) || r.application_id < 1
      || typeof r.application_name !== "string" || typeof r.status !== "string"
      || !nullableText(r.reason) || !nullableText(r.decision_note) || typeof r.created_at !== "string"
      || !nullableText(r.decided_at) || !nullableText(r.expires_at)
      || typeof r.stage !== "number" || !Number.isInteger(r.stage)
      || typeof r.stages_total !== "number" || !Number.isInteger(r.stages_total)) return false;
    seen.add(r.id);
    return true;
  });
}

function reconcileChecklist(previous: Checklist, catalog: Item[], history: Req[]): Checklist {
  const byId = new Map(catalog.map((a) => [a.id, a]));
  const submittedIds = new Set(previous.submitted.map((entry) => entry.id));
  // A successful submission is not an approval. If the immediately refreshed
  // catalog still says "available", retain a page-local guard until the catalog
  // confirms pending/absence, or this exact request is observed closed. Do not
  // infer closure from an absent row in the capped history.
  const submitted = previous.submitted.filter(({ id, requestId }) => {
    const app = byId.get(id);
    return app && !app.pending && !history.some((r) => r.id === requestId && r.application_id === id
      && ["approved", "denied", "canceled", "expired"].includes(r.status));
  });
  const ids: number[] = [];
  let pendingRemoved = 0, unavailableRemoved = 0;
  for (const id of previous.ids) {
    const app = byId.get(id);
    if (!app) unavailableRemoved++;
    else if (app.pending) pendingRemoved++;
    else if (!submittedIds.has(id)) ids.push(id);
  }
  return { ids, submitted, pendingRemoved, unavailableRemoved };
}

const appLabel = (a: Item) => a.name.trim() || `Unnamed application #${a.id}`;
const TONE: Record<string, "neutral" | "good" | "bad" | "info"> = { pending: "info", approved: "good", denied: "bad", canceled: "neutral", expired: "neutral" };

/** Okta-style "add apps": things I could ask for, and where my requests stand. */
export default function RequestAccess() {
  // AuthGuard already supplies the caller. Key all page-local state by that
  // identity so a change of caller cannot carry a plan to another account.
  const user = useCurrentUser();
  return <RequestAccessContent key={user?.id ?? "no-context"} />;
}

function RequestAccessContent() {
  const [items, setItems] = useState<Item[] | null>(null);
  const [reqs, setReqs] = useState<Req[]>([]);
  const [open, setOpen] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [days, setDays] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<CatalogStatus>("all");
  const [catalogLoad, setCatalogLoad] = useState<CatalogLoad>("loading");
  const [checklist, setChecklist] = useState<Checklist>(emptyChecklist);
  const [sending, setSending] = useState(false);
  const submitting = useRef(false);
  const started = useRef(false);
  const alive = useRef(false);
  const loadVersion = useRef(0);
  const ready = catalogLoad === "ready";
  const awaitingStatus = new Set(checklist.submitted.map((entry) => entry.id));
  const availableById = new Map(items?.filter((a) => !a.pending && !awaitingStatus.has(a.id)).map((a) => [a.id, a]));
  const selected = ready ? checklist.ids.flatMap((id) => {
    const item = availableById.get(id);
    return item ? [item] : [];
  }) : [];
  const selectedIds = new Set(selected.map((a) => a.id));
  const term = query.trim().toLowerCase();
  const visible = items?.filter((app) =>
    (status === "all" || app.pending === (status === "pending")) &&
    (!term || app.name.toLowerCase().includes(term) || app.description?.toLowerCase().includes(term))
  ) ?? [];
  const visibleIds = new Set(visible.map((app) => app.id));

  function clearFilters() {
    setQuery("");
    setStatus("all");
  }

  const load = useCallback(async (sentAppName?: string) => {
    const version = ++loadVersion.current;
    setCatalogLoad("loading");
    try {
      const [c, r] = await Promise.all([http<{ items: Item[] }>("/me/access/catalog"), http<{ items: Req[] }>("/me/access/requests")]);
      if (!alive.current || version !== loadVersion.current) return;
      if (!validCatalog(c?.items) || !validHistory(r?.items)) throw new Error("Could not load a valid access catalog");
      setItems(c.items); setReqs(r.items);
      setChecklist((previous) => reconcileChecklist(previous, c.items, r.items));
      setCatalogLoad("ready");
    } catch (e) {
      if (!alive.current || version !== loadVersion.current) return;
      setCatalogLoad("unavailable");
      const detail = e instanceof Error ? e.message : "Could not load";
      setMsg({ ok: false, text: sentAppName === undefined ? detail : `Request for ${sentAppName} was sent, but current catalog and request history could not be refreshed. ${detail}` });
    }
  }, []);
  useEffect(() => {
    alive.current = true;
    if (!started.current) { started.current = true; load(); }
    return () => { alive.current = false; };
  }, [load]);

  useEffect(() => {
    if (!ready || open === null || sending) return;
    const app = items?.find((a) => a.id === open && !a.pending);
    if (!app || checklist.submitted.some((entry) => entry.id === open)) { setOpen(null); setReason(""); setDays(""); return; }
    if (!app.durations.includes(Number(days))) setDays(app.durations[0] ? String(app.durations[0]) : "");
  }, [ready, items, open, days, sending, checklist.submitted]);

  function toggleChecklist(id: number, checked: boolean) {
    if (!ready || !availableById.has(id)) return;
    setChecklist((previous) => ({
      ...previous,
      ids: checked ? (previous.ids.includes(id) ? previous.ids : [...previous.ids, id]) : previous.ids.filter((x) => x !== id),
    }));
  }

  function openPlanned(id: number) {
    if (!ready || submitting.current || !selectedIds.has(id)) return;
    const app = availableById.get(id);
    if (!app) return;
    if (!visibleIds.has(id)) clearFilters();
    if (open !== id) {
      setMsg(null);
      setOpen(id);
      setReason("");
      setDays(app.durations[0] ? String(app.durations[0]) : "");
    }
    requestAnimationFrame(() => {
      if (!alive.current) return;
      const editor = document.getElementById(`why-${id}`);
      editor?.scrollIntoView({ block: "center" });
      editor?.focus({ preventScroll: true });
    });
  }

  async function submit(a: Item) {
    if (!ready || !availableById.has(a.id) || submitting.current || open !== a.id
      || (a.durations.length > 0 && !a.durations.includes(Number(days)))) return;
    submitting.current = true;
    setSending(true);
    setMsg(null);
    try {
      const response = await http<{ id?: unknown }>("/me/access/requests", { method: "POST", body: { application_id: a.id, reason, duration_days: a.durations.length ? Number(days) : null } });
      if (!alive.current) return;
      const requestId = typeof response?.id === "number" && Number.isSafeInteger(response.id) && response.id > 0 ? response.id : null;
      setChecklist((previous) => ({ ...previous, submitted: [...previous.submitted.filter((entry) => entry.id !== a.id), { id: a.id, requestId }] }));
      setOpen(null); setReason(""); setDays("");
      setMsg({ ok: true, text: `Request for ${a.name} sent. You will see it under My apps once it is approved.` });
      await load(appLabel(a));
    } catch (e) {
      if (alive.current) setMsg({ ok: false, text: e instanceof Error ? e.message : "Could not send the request" });
    } finally {
      submitting.current = false;
      if (alive.current) setSending(false);
    }
  }
  async function cancel(r: Req) {
    setMsg(null);
    try { await http(`/me/access/requests/${r.id}/cancel`, { method: "POST" }); if (alive.current) await load(); }
    catch (e) { if (alive.current) setMsg({ ok: false, text: e instanceof Error ? e.message : "Could not cancel" }); }
  }

  // A denied or canceled request can be sent again with the same reason, if the app can still be requested.
  function again(r: Req) {
    if (!ready || submitting.current || !requestable(r.application_id)) return;
    setMsg(null);
    if (!visibleIds.has(r.application_id)) clearFilters();
    setOpen(r.application_id);
    setReason(r.reason ?? "");
    const app = items?.find((a) => a.id === r.application_id);
    setDays(app?.durations[0] ? String(app.durations[0]) : "");
    requestAnimationFrame(() => {
      if (alive.current) document.getElementById(`why-${r.application_id}`)?.scrollIntoView({ block: "center" });
    });
  }
  const requestable = (id: number) => ready && availableById.has(id);

  return (
    <div className="max-w-4xl">
      <PageHeader title="Request access" />
      {msg && <Alert variant={msg.ok ? "default" : "destructive"} className="mb-4" role="status"><AlertDescription>{msg.text}</AlertDescription></Alert>}
      {catalogLoad === "loading" && <p role="status" className="mb-6 text-sm text-muted-foreground">Loading apps…</p>}
      <Card className="mb-6" data-testid="access-checklist">
        <CardHeader>
          <h2 className="text-base font-medium text-card-foreground">My access checklist</h2>
          <p className="text-sm text-muted-foreground">Plan the apps you need, then review and send each request separately. Your checklist does not submit requests or grant access and resets when you leave this page.</p>
        </CardHeader>
        <CardContent className="space-y-3">
          {!ready ? <p role="status" className="text-sm text-muted-foreground">{catalogLoad === "loading" ? "Checklist paused while apps load." : "Checklist unavailable. Reload this page or wait for the next successful catalog refresh."}</p> : <>
            <div role="status" className="space-y-1 text-sm">
              <p className="font-medium">{selected.length} selected for review</p>
              {checklist.pendingRemoved > 0 && <p className="text-muted-foreground">{checklist.pendingRemoved} {checklist.pendingRemoved === 1 ? "app is" : "apps are"} now requested (pending) and removed from the checklist. See My requests.</p>}
              {awaitingStatus.size > 0 && <p className="text-muted-foreground">{awaitingStatus.size} {awaitingStatus.size === 1 ? "request was" : "requests were"} sent but current catalog status is unconfirmed. Check My requests or reload before requesting again.</p>}
              {checklist.unavailableRemoved > 0 && <p className="text-muted-foreground">{checklist.unavailableRemoved} {checklist.unavailableRemoved === 1 ? "app is" : "apps are"} no longer listed and removed from the checklist. This does not indicate an approval or denial.</p>}
            </div>
            {selected.length === 0 ? <p className="text-sm text-muted-foreground">{availableById.size > 0 ? "Add available apps from the catalog below to make a plan." : "No available apps to add to your checklist right now."}</p> : <>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" size="sm" disabled={sending} onClick={() => openPlanned(selected[0].id)}>Review next app</Button>
                <span className="min-w-0 break-words text-sm text-muted-foreground">Next: {appLabel(selected[0])}</span>
              </div>
              <ol aria-label="Apps selected for review" className="divide-y rounded-lg border px-3">
                {selected.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span className="min-w-0 break-words text-sm font-medium">{appLabel(a)}</span>
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" size="sm" variant="outline" disabled={sending} aria-label={`Review request for ${appLabel(a)}`} onClick={() => openPlanned(a.id)}>Review</Button>
                      <Button type="button" size="sm" variant="ghost" aria-label={`Remove ${appLabel(a)} from checklist`} onClick={() => toggleChecklist(a.id, false)}>Remove</Button>
                    </div>
                  </li>
                ))}
              </ol>
            </>}
          </>}
        </CardContent>
      </Card>
      {ready && items && items.length > 0 && (
        <div className="mb-4 space-y-2">
          <div className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(10rem,auto)_auto]">
            <label className="space-y-1 text-sm font-medium">
              <span>Search apps</span>
              <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Name or description" />
            </label>
            <label className="space-y-1 text-sm font-medium">
              <span>Request status</span>
              <select className={selectFieldClass} value={status} onChange={(e) => setStatus(e.target.value as CatalogStatus)}>
                <option value="all">All apps</option>
                <option value="available">Available to request</option>
                <option value="pending">Pending request</option>
              </select>
            </label>
            <Button type="button" variant="outline" size="sm" disabled={!query && status === "all"} onClick={clearFilters}>Clear filters</Button>
          </div>
          <p role="status" className="text-sm text-muted-foreground">
            {visible.length} of {items.length} {items.length === 1 ? "app" : "apps"}
          </p>
          {visible.length === 0 && <p className="text-sm text-muted-foreground">No apps match these filters. Try a different search or clear the filters.</p>}
        </div>
      )}
      {ready && items && items.length === 0 && <p className="mb-6 text-sm text-muted-foreground" data-testid="no-catalog">There is nothing to request right now.</p>}
      <ul hidden={!ready} className={ready ? "mb-8 grid gap-3 sm:grid-cols-2" : "hidden"} data-testid="catalog">
        {items?.map((a) => (
          <li key={a.id} hidden={!visibleIds.has(a.id)} className="rounded-xl border bg-card p-4 shadow-sm" data-testid={`catalog-${a.id}`}>
            <div className="flex items-center gap-3">
              <AppIcon path={`/me/access/catalog/${a.id}/icon`} name={a.name} hasIcon={a.has_icon} size={40} />
              <div className="min-w-0 flex-1"><div className="truncate font-medium">{a.name}</div>{a.description && <div className="line-clamp-2 text-xs text-muted-foreground">{a.description}</div>}</div>
              {a.pending ? <Badge tone="info">Requested</Badge> : awaitingStatus.has(a.id) ? <span className="max-w-24 text-right text-xs text-muted-foreground">Sent · status unconfirmed</span> : <Button size="sm" variant="outline" aria-label={`Request ${a.name}`} disabled={!ready || sending} onClick={() => { setOpen(open === a.id ? null : a.id); setReason(""); setDays(a.durations[0] ? String(a.durations[0]) : ""); }}>Request</Button>}
            </div>
            {!a.pending && !awaitingStatus.has(a.id) && <label className="mt-3 flex items-center gap-2 text-sm text-muted-foreground">
              <input type="checkbox" aria-label={`Add to checklist: ${appLabel(a)}`} checked={selectedIds.has(a.id)} disabled={!ready}
                className="h-4 w-4 shrink-0 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                onChange={(e) => toggleChecklist(a.id, e.target.checked)} />
              Add to checklist
            </label>}
            {ready && availableById.has(a.id) && open === a.id && (
              <form className="mt-3 space-y-2" onSubmit={(e) => { e.preventDefault(); submit(a); }}>
                <label className="text-xs text-muted-foreground" htmlFor={`why-${a.id}`}>Why do you need it?{a.reason_required ? " (required)" : " (optional)"}</label>
                <textarea id={`why-${a.id}`} className="w-full rounded-md border border-muted-foreground bg-background p-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" rows={2} disabled={sending} maxLength={500} required={a.reason_required} value={reason} onChange={(e) => setReason(e.target.value)} />
                {a.durations.length > 0 && (<>
                  <label className="block text-xs text-muted-foreground" htmlFor={`days-${a.id}`}>How long do you need it?</label>
                  <select id={`days-${a.id}`} className="w-full rounded-md border border-muted-foreground bg-background p-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" disabled={sending} value={days} onChange={(e) => setDays(e.target.value)}>
                    {a.durations.map((d) => <option key={d} value={d}>{d} days</option>)}
                  </select>
                </>)}
                <Button type="submit" size="sm" data-testid="send-request" disabled={sending || (a.durations.length > 0 && !a.durations.includes(Number(days)))}>Send request</Button>
              </form>
            )}
          </li>
        ))}
      </ul>
      <Card>
        <CardHeader><CardTitle>My requests</CardTitle></CardHeader>
        <CardContent>
          {!ready && reqs.length > 0 && <p role="status" className="mb-2 text-sm text-muted-foreground">Showing last loaded request history. Current status may be unavailable.</p>}
          {reqs.length === 0 ? <p className="text-sm text-muted-foreground">{catalogLoad === "loading" ? "Loading request history…" : ready ? "You have not asked for anything yet." : "Request history unavailable."}</p> : (
            <ul className="divide-y text-sm" data-testid="my-requests">
              {reqs.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span><strong>{r.application_name}</strong> <Badge tone={TONE[r.status] ?? "neutral"}>{r.status}</Badge>{r.decision_note ? <span className="ml-2 text-muted-foreground">“{r.decision_note}”</span> : r.status === "denied" ? <span className="ml-2 text-muted-foreground">No reason was given.</span> : null}</span>
                  <span className="flex items-center gap-2 text-muted-foreground">
                    {r.status === "pending" ? `Sent ${fmt(r.created_at)}${r.stages_total > 1 ? ` · step ${r.stage} of ${r.stages_total}` : ""}` : r.status === "approved" && r.expires_at ? `Approved, until ${fmt(r.expires_at)}` : r.decided_at ? `${r.status === "approved" ? "Approved" : r.status === "denied" ? "Denied" : "Closed"} ${fmt(r.decided_at)}` : fmt(r.created_at)}
                    {r.status === "pending" && <Button size="sm" variant="ghost" aria-label={`Cancel request for ${r.application_name}`} onClick={() => cancel(r)}>Cancel</Button>}
                    {(r.status === "denied" || r.status === "canceled") && requestable(r.application_id) && <Button size="sm" variant="outline" aria-label={`Request again: ${r.application_name}`} disabled={sending} onClick={() => again(r)}>Request again</Button>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
