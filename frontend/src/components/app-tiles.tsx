"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowRight, ArrowUp, Compass, ExternalLink, KeyRound, Plus, Search, Settings2, Star, Trash2 } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { AppIcon } from "@/components/app-icon";
import { fieldClass } from "@/components/bits";
import { http } from "@/lib/http";
import type { MyApp } from "@/lib/applications";

type Section = { id: number; name: string; position: number };
type Pref = { favorite: boolean; section_id: number | null; position: number; last_launched_at: string | null };
type Overview = { sections: Section[]; apps: Record<string, Pref>; recent: number[] };
const OLD_PINS = "if.pinned-apps";
const NONE: Pref = { favorite: false, section_id: null, position: 0, last_launched_at: null };

function validApps(value: unknown): value is MyApp[] {
  if (!Array.isArray(value)) return false;
  const ids = new Set<number>();
  return value.every((a) => {
    if (!a || !Number.isSafeInteger(a.id) || a.id <= 0 || ids.has(a.id) ||
        typeof a.name !== "string" || (a.description !== null && typeof a.description !== "string") ||
        typeof a.sign_on_mode !== "string" || typeof a.launchable !== "boolean" || typeof a.has_icon !== "boolean") return false;
    ids.add(a.id);
    return true;
  });
}

/** Preferences can fail independently of the authoritative list; keep the last valid overview on failure. */
function validOverview(value: Overview | null): value is Overview {
  if (!value || !Array.isArray(value.sections) || !Array.isArray(value.recent) ||
      !value.apps || typeof value.apps !== "object" || Array.isArray(value.apps)) return false;
  const ids = new Set<number>();
  return value.sections.every((s) => {
    if (!s || !Number.isSafeInteger(s.id) || s.id <= 0 || ids.has(s.id) ||
        typeof s.name !== "string" || !Number.isFinite(s.position)) return false;
    ids.add(s.id);
    return true;
  }) && value.recent.every((id) => Number.isSafeInteger(id) && id > 0) &&
    new Set(value.recent).size === value.recent.length &&
    Object.values(value.apps).every((p) => p && typeof p.favorite === "boolean" &&
      (p.section_id === null || Number.isSafeInteger(p.section_id)) && Number.isFinite(p.position));
}

/** Dashboard-only guidance; never initiates a request or an app launch. */
export function StartHere({ apps, unavailable = false, onFindApp }: {
  apps: MyApp[] | null;
  unavailable?: boolean;
  onFindApp?: () => void;
}) {
  const launchable = apps?.filter((a) => a.launchable === true).length ?? 0;
  const canFind = !unavailable && launchable > 0 && !!onFindApp;
  const guidance = unavailable ? "We couldn’t confirm which apps are available to you. You can still request or track access."
    : apps === null ? "Checking which apps are available to you…"
    : apps.length === 0 ? "No apps are currently listed for you. When an app becomes available, it will appear here."
    : launchable === 0 ? "Your apps are listed below, but none has a launch link. You can request or track access if you need another app."
    : `${launchable} of ${apps.length} listed ${apps.length === 1 ? "app has" : "apps have"} a launch link. Find an app below to choose what to open.`;
  return (
    <Card className="mb-6 border-primary/30" data-testid="start-here">
      <CardContent className="flex flex-col gap-4 p-4 sm:p-5">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary"><Compass aria-hidden="true" className="h-5 w-5" /></span>
          <div className="min-w-0 space-y-1">
            <h3 className="text-base font-semibold">Start here</h3>
            <p role="status" className="text-sm text-muted-foreground">{guidance}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {canFind && <Button type="button" onClick={onFindApp} className="w-full sm:w-auto"><Search aria-hidden="true" className="mr-2 h-4 w-4" /> Find an app</Button>}
          <Button asChild variant={canFind ? "outline" : "default"} className="w-full sm:w-auto">
            <Link href="/apps/request" prefetch={false}>Request or track access <ArrowRight aria-hidden="true" className="ml-2 h-4 w-4" /></Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

/** The signed-in user's applications: favourites, recently used, own sections, search. Preferences live on the server. */
export function AppTiles({ startHere = false }: { startHere?: boolean } = {}) {
  const [apps, setApps] = useState<MyApp[] | null>(null);
  const [appsUnavailable, setAppsUnavailable] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const [ov, setOv] = useState<Overview>({ sections: [], apps: {}, recent: [] });
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [organise, setOrganise] = useState(false);
  const [newSection, setNewSection] = useState("");
  const started = useRef(false);

  const loadPrefs = useCallback(() => http<Overview>("/me/dashboard").then((overview) => {
    if (startHere && !validOverview(overview)) throw new Error("Could not load your app preferences");
    setOv(overview);
  }).catch((e) => setErr(e.message)), [startHere]);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    (async () => {
      try {
        const r = await http<{ items: MyApp[] }>("/me/apps");
        if (startHere && !validApps(r?.items)) throw new Error("Could not load your apps");
        setApps(r.items);
        // one-time move of the old browser-only pins to the account
        try {
          const old = JSON.parse(localStorage.getItem(OLD_PINS) ?? "[]");
          if (Array.isArray(old) && old.length) await http("/me/dashboard/import-favorites", { method: "POST", body: { app_ids: old.filter((x: unknown) => typeof x === "number") } });
          localStorage.removeItem(OLD_PINS);
        } catch { /* storage unavailable or import refused: nothing to move */ }
        await loadPrefs();
      } catch (e) {
        setAppsUnavailable(true);
        setErr(e instanceof Error ? e.message : "Could not load your apps");
      }
    })();
  }, [loadPrefs, startHere]);

  const pref = (id: number) => ov.apps[String(id)] ?? NONE;

  async function act(fn: () => Promise<unknown>) {
    setErr(null);
    try { await fn(); await loadPrefs(); } catch (e) { setErr(e instanceof Error ? e.message : "That did not work"); }
  }
  const put = (id: number, body: object) => act(() => http(`/me/dashboard/apps/${id}`, { method: "PUT", body }));

  const searching = q.trim() !== "";
  const matches = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (apps ?? []).filter((a) => !t || a.name.toLowerCase().includes(t) || (a.description ?? "").toLowerCase().includes(t));
  }, [apps, q]);

  const byOrder = (list: MyApp[]) => [...list].sort((a, b) => pref(a.id).position - pref(b.id).position || a.name.localeCompare(b.name));
  const favourites = byOrder(matches.filter((a) => pref(a.id).favorite));
  const rest = matches.filter((a) => !pref(a.id).favorite);
  const knownSections = new Set(ov.sections.map((s) => s.id));
  const inSection = (sid: number | null) => byOrder(rest.filter((a) => (pref(a.id).section_id && knownSections.has(pref(a.id).section_id!) ? pref(a.id).section_id : null) === sid));
  const recent = ov.recent.map((id) => (apps ?? []).find((a) => a.id === id)).filter((a): a is MyApp => !!a && a.launchable);

  async function launch(a: MyApp) {
    setErr(null);
    const w = window.open("about:blank", "_blank");  // opened synchronously so popup blockers allow it
    try {
      const r = await http<{ url: string }>(`/me/apps/${a.id}/launch`, { method: "POST" });
      if (w) { w.opener = null; w.location.href = r.url; } else window.location.href = r.url;
      loadPrefs();
    } catch (e) {
      w?.close();
      setErr(e instanceof Error ? e.message : "Could not open the application");
    }
  }

  function tile(a: MyApp) {
    const p = pref(a.id);
    return (
      <li key={a.id} className="group relative flex min-w-0 flex-col rounded-2xl border bg-card" data-testid={`tile-${a.id}`}>
        <button type="button" disabled={!a.launchable} onClick={() => launch(a)} aria-label={a.launchable ? `Open ${a.name}` : `${a.name} (no launch link)`}
          title={a.description ?? a.name} className="flex min-h-[168px] w-full flex-1 flex-col items-center justify-center gap-3 rounded-2xl border border-transparent px-6 py-8 text-center transition-colors hover:border-border hover:bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60">
          <span className="rounded-[20px] bg-card p-1.5 ring-1 ring-border"><AppIcon path={`/me/apps/${a.id}/icon`} name={a.name} hasIcon={a.has_icon} size={56} decorativeInitial /></span>
          <span className="line-clamp-2 text-sm font-medium">{a.name}</span>
          {a.launchable && !organise && <ExternalLink aria-hidden className="h-3.5 w-3.5 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />}
        </button>
        {a.sign_on_mode === "swa" && (
          <a href={`/swa/continue?app=${a.id}&manage=1`} aria-label={`Change saved sign-in for ${a.name}`} title="Change saved sign-in"
            className="absolute left-2 top-2 rounded-md p-1 text-muted-foreground opacity-60 hover:bg-muted hover:opacity-100 focus-visible:opacity-100 group-hover:opacity-100">
            <KeyRound className="h-3.5 w-3.5" />
          </a>
        )}
        <button type="button" onClick={() => put(a.id, { favorite: !p.favorite })} aria-pressed={p.favorite} aria-label={p.favorite ? `Remove ${a.name} from favourites` : `Add ${a.name} to favourites`}
          className="absolute right-2 top-2 rounded-md p-1 text-muted-foreground opacity-60 hover:bg-muted hover:opacity-100 focus-visible:opacity-100 group-hover:opacity-100">
          <Star className={"h-3.5 w-3.5 " + (p.favorite ? "fill-primary text-primary" : "")} />
        </button>
        {organise && (
          <div className="flex flex-wrap items-center justify-center gap-1 border-t bg-muted/30 p-2">
            <Button type="button" variant="ghost" size="sm" aria-label={`Move ${a.name} earlier`} onClick={() => put(a.id, { move: "earlier" })}><ArrowUp className="h-3.5 w-3.5" /></Button>
            <Button type="button" variant="ghost" size="sm" aria-label={`Move ${a.name} later`} onClick={() => put(a.id, { move: "later" })}><ArrowDown className="h-3.5 w-3.5" /></Button>
            <select aria-label={`Section for ${a.name}`} className="h-9 w-full min-w-0 rounded-md border border-muted-foreground bg-background px-2 text-xs" value={p.section_id ?? ""}
              onChange={(e) => put(a.id, e.target.value ? { section_id: Number(e.target.value) } : { clear_section: true })}>
              <option value="">Other</option>
              {ov.sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
        )}
      </li>
    );
  }

  const grid = (list: MyApp[], id: string) => (
    <ul className="grid grid-cols-1 items-stretch gap-4 min-[400px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-4" data-testid={id}>{list.map((a) => tile(a))}{id === "my-apps" && !searching && !startHere && (
      <li>
        <Link href="/apps/request" data-testid="add-apps-tile" className="flex h-full min-h-[132px] w-full flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed p-4 text-center text-sm text-muted-foreground transition hover:border-primary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <Plus aria-hidden className="h-6 w-6" /> Add apps
        </Link>
      </li>
    )}</ul>
  );

  const hasApps = !!apps && apps.length > 0;
  const otherApps = inSection(null);

  return (
    <div data-testid="app-tiles">
      {err && <Alert variant="destructive" className="mb-4" role="status"><AlertDescription>{err}</AlertDescription></Alert>}
      {startHere && <StartHere apps={apps} unavailable={appsUnavailable} onFindApp={() => searchInput.current?.focus()} />}
      {hasApps && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <div className="relative min-w-[160px] max-w-xl flex-1">
            <Search className="pointer-events-none absolute left-4 top-3 h-5 w-5 text-muted-foreground" />
            <Input ref={searchInput} aria-label="Search my apps" placeholder="Search your apps" className="h-11 rounded-full pl-11 text-base" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <Button type="button" variant={organise ? "default" : "outline"} size="sm" aria-pressed={organise} onClick={() => setOrganise((v) => !v)} data-testid="organise-toggle">
            <Settings2 className="mr-1 h-4 w-4" /> {organise ? "Done organizing" : "Organise"}
          </Button>
        </div>
      )}
      {apps && apps.length === 0 && !startHere && (
        <div className="rounded-2xl border-2 border-dashed p-8 text-center" data-testid="no-apps">
          <p className="text-sm text-muted-foreground">No applications have been assigned to you yet. When an administrator gives you access, they appear here.</p>
          <Link href="/apps/request" className="mt-3 inline-flex items-center gap-1 text-sm font-medium underline-offset-4 hover:underline"><Plus aria-hidden className="h-4 w-4" /> Request access to an app</Link>
        </div>
      )}
      {organise && <p className="mb-4 text-sm text-muted-foreground">Organize your apps: move them earlier or later, choose a section, or add a new section below. Changes save automatically.</p>}
      {hasApps && matches.length === 0 && <p className="text-sm text-muted-foreground">No app matches “{q}”.</p>}

      {!searching && recent.length > 0 && (
        <section className="mb-6" aria-labelledby="recent-h" data-testid="recent-apps">
          <h3 id="recent-h" className="mb-2 text-base font-semibold">Recently used</h3>
          <ul className="flex flex-wrap gap-2">
            {recent.map((a) => (
              <li key={a.id}>
                <button type="button" onClick={() => launch(a)} aria-label={`Recent: ${a.name}`} className="flex items-center gap-2 rounded-full border bg-card px-3 py-1.5 text-sm shadow-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <AppIcon path={`/me/apps/${a.id}/icon`} name={a.name} hasIcon={a.has_icon} size={20} /> {a.name}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {favourites.length > 0 && (
        <section className="mb-6" aria-labelledby="fav-h" data-testid="favourites">
          <h3 id="fav-h" className="mb-2 text-base font-semibold">Favourites</h3>
          {grid(favourites, "fav-apps")}
        </section>
      )}

      {ov.sections.map((s, i) => {
        const list = inSection(s.id);
        if (searching && list.length === 0) return null;
        return (
          <section key={s.id} className="mb-6" aria-labelledby={`sec-${s.id}`} data-testid={`section-${s.id}`}>
            <div className="mb-2 flex flex-wrap items-center gap-1">
              <h3 id={`sec-${s.id}`} className="text-base font-semibold">{s.name}</h3>
              {organise && (
                <>
                  <Button type="button" variant="ghost" size="sm" aria-label={`Move section ${s.name} earlier`} disabled={i === 0} onClick={() => act(() => http(`/me/dashboard/sections/${s.id}`, { method: "PATCH", body: { move: "earlier" } }))}><ArrowUp className="h-3.5 w-3.5" /></Button>
                  <Button type="button" variant="ghost" size="sm" aria-label={`Move section ${s.name} later`} disabled={i === ov.sections.length - 1} onClick={() => act(() => http(`/me/dashboard/sections/${s.id}`, { method: "PATCH", body: { move: "later" } }))}><ArrowDown className="h-3.5 w-3.5" /></Button>
                  <Button type="button" variant="ghost" size="sm" aria-label={`Rename section ${s.name}`} onClick={() => { const n = window.prompt("Section name", s.name); if (n?.trim()) act(() => http(`/me/dashboard/sections/${s.id}`, { method: "PATCH", body: { name: n } })); }}>Rename</Button>
                  <Button type="button" variant="ghost" size="sm" aria-label={`Delete section ${s.name}`} onClick={() => act(() => http(`/me/dashboard/sections/${s.id}`, { method: "DELETE" }))}><Trash2 className="h-3.5 w-3.5" /></Button>
                </>
              )}
            </div>
            {list.length > 0 ? grid(list, `sec-apps-${s.id}`) : <p className="text-xs text-muted-foreground">{organise ? "Empty. Use an app’s Section menu to file it here." : "No apps in this section."}</p>}
          </section>
        );
      })}

      {otherApps.length > 0 && (
        <section className="mb-6" aria-labelledby="other-h" data-testid="other-apps">
          {(ov.sections.length > 0 || favourites.length > 0) && <h3 id="other-h" className="mb-2 text-base font-semibold">{ov.sections.length > 0 ? "Other" : "All apps"}</h3>}
          {grid(otherApps, "my-apps")}
        </section>
      )}

      {organise && (
        <form className="mt-6 flex max-w-xl flex-col gap-3 rounded-xl border bg-card p-4 sm:flex-row sm:items-center" onSubmit={(e) => { e.preventDefault(); const n = newSection.trim(); if (!n) return; setNewSection(""); act(() => http("/me/dashboard/sections", { method: "POST", body: { name: n } })); }}>
          <Input aria-label="New section name" placeholder="New section…" maxLength={40} value={newSection} onChange={(e) => setNewSection(e.target.value)} />
          <Button type="submit" variant="default" className="shrink-0 whitespace-nowrap" disabled={!newSection.trim()} data-testid="add-section"><Plus className="mr-1 h-4 w-4 shrink-0" /> Add section</Button>
        </form>
      )}
    </div>
  );
}

