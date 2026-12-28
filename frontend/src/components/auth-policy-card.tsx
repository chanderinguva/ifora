"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { fieldClass } from "@/components/bits";
import { http } from "@/lib/http";
import { useDirty } from "@/lib/use-dirty";
import { SaveButton } from "@/components/save-button";
import { PolicySimulator } from "@/components/policy-simulator";

type Zone = { id: number; name: string };
type Policy = { configured: boolean; require_mfa: boolean; reauth_minutes: number | null; allowed_zone_ids: number[]; blocked_zone_ids: number[] };
const REAUTH = [[0, "Not required"], [5, "5 minutes"], [15, "15 minutes"], [30, "30 minutes"], [60, "1 hour"], [240, "4 hours"], [480, "8 hours"], [1440, "24 hours"]] as const;

export function AuthPolicyCard({ appId }: { appId: number }) {
  return <AppPolicyCard key={appId} appId={appId} />;
}

function AppPolicyCard({ appId }: { appId: number }) {
  const [p, setP] = useState<Policy | null>(null);
  const [saved, setSaved] = useState<Policy | "loading" | "unknown">("loading");
  // Only the newest policy request can confirm the saved state.
  const requests = useRef({
    policy: 0, mutation: 0, zones: 0, confirmation: 0,
    active: new Set<{ overlapped: boolean }>(),
  }).current;
  const beginMutation = () => {
    const operation = { overlapped: requests.active.size > 0 };
    if (operation.overlapped) {
      // Request order is not commit order. Neither response can establish
      // what was saved once these writes have raced.
      for (const active of requests.active) active.overlapped = true;
      requests.confirmation++;
      setSaved("unknown");
    }
    requests.active.add(operation);
    return operation;
  };
  const [zones, setZones] = useState<Zone[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const { dirty, markClean } = useDirty(p && { require_mfa: p.require_mfa, reauth_minutes: p.reauth_minutes || null, allowed: [...p.allowed_zone_ids].sort(), blocked: [...p.blocked_zone_ids].sort() }, p !== null);
  const load = useCallback((confirmSaved = true) => {
    const request = ++requests.policy;
    const namesRequest = ++requests.zones;
    const confirmation = requests.confirmation;
    http<Policy>(`/admin/applications/${appId}/policy`).then((x) => {
      if (request !== requests.policy) return;
      setP(x); markClean();
      if (confirmSaved && confirmation === requests.confirmation) setSaved(x);
    }).catch((e) => {
      if (request !== requests.policy) return;
      if (confirmSaved && confirmation === requests.confirmation) setSaved("unknown");
      setMsg({ ok: false, text: e.message });
    });
    http<{ items: Zone[] }>("/admin/network-zones").then((r) => {
      if (namesRequest === requests.zones) setZones(r.items);
    }).catch(() => {});
  }, [appId, markClean, requests]);
  useEffect(() => {
    load();
    return () => { requests.policy++; requests.mutation++; requests.zones++; };
  }, [load, requests]);

  const toggle = (key: "allowed_zone_ids" | "blocked_zone_ids", other: "allowed_zone_ids" | "blocked_zone_ids", id: number) => {
    if (!p) return;
    const has = p[key].includes(id);
    setP({ ...p, [key]: has ? p[key].filter((x) => x !== id) : [...p[key], id], [other]: p[other].filter((x) => x !== id) });
  };
  async function save() {
    if (!p) return;
    const request = ++requests.mutation;
    const operation = beginMutation();
    setMsg(null);
    try {
      const r = await http<Policy>(`/admin/applications/${appId}/policy`, { method: "PUT", body: { require_mfa: p.require_mfa, reauth_minutes: p.reauth_minutes || null, allowed_zone_ids: p.allowed_zone_ids, blocked_zone_ids: p.blocked_zone_ids } });
      if (request !== requests.mutation) return;
      requests.policy++;
      setP(r); markClean(); setMsg({ ok: true, text: "Policy saved" });
      if (!operation.overlapped) setSaved(r);
    } catch (e) {
      if (request === requests.mutation) setMsg({ ok: false, text: e instanceof Error ? e.message : "Failed" });
    } finally {
      requests.active.delete(operation);
    }
  }
  async function remove() {
    const request = ++requests.mutation;
    const operation = beginMutation();
    try {
      await http(`/admin/applications/${appId}/policy`, { method: "DELETE" });
      if (request !== requests.mutation) return;
      setMsg({ ok: true, text: "Policy removed" });
      if (!operation.overlapped) setSaved("loading");
      load(!operation.overlapped);
    } catch (e) {
      if (request === requests.mutation) setMsg({ ok: false, text: e instanceof Error ? e.message : "Failed" });
    } finally {
      requests.active.delete(operation);
    }
  }

  const zoneNames = (ids: number[], empty: string) => ids.length
    ? ids.map((id) => zones.find((z) => z.id === id)?.name ?? `Zone #${id} (name unavailable)`).join(", ")
    : empty;

  const checks = (key: "allowed_zone_ids" | "blocked_zone_ids", other: "allowed_zone_ids" | "blocked_zone_ids", label: string, hint: string) => (
    <fieldset className="min-w-0 space-y-2 rounded-md border px-3 pb-3 pt-1">
      <legend className="px-1 text-sm font-semibold">{label}</legend>
      <p className="text-xs text-muted-foreground">{hint}</p>
      {zones.length === 0 ? <p className="text-sm text-muted-foreground">No zones yet. <Link className="underline" href="/admin/network-zones">Create one</Link>.</p> :
        zones.map((z) => <label key={z.id} className="flex items-start gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent/40"><input className="mt-0.5 shrink-0" type="checkbox" checked={p?.[key].includes(z.id) ?? false} onChange={() => toggle(key, other, z.id)} /> <span className="min-w-0 break-words">{z.name}</span></label>)}
    </fieldset>
  );

  return (
    <Card className="mb-6" data-testid="auth-policy">
      <CardHeader><CardTitle>Authentication policy</CardTitle></CardHeader>
      <CardContent className="space-y-4 text-sm">
        <p className="text-muted-foreground">Extra conditions for signing in to this application, checked each time a sign-in is completed. Being assigned is still required.</p>
        {msg && <Alert variant={msg.ok ? "default" : "destructive"} role="status"><AlertDescription>{msg.text}</AlertDescription></Alert>}
        <section aria-label="Saved app sign-in requirements" className="space-y-3 rounded-lg border bg-muted/30 p-3 sm:p-4">
          <h3 className="font-semibold">Saved app sign-in requirements</h3>
          {saved === "loading" ? <p role="status" className="text-muted-foreground">Checking saved requirements…</p>
            : saved === "unknown" ? <p role="status" className="text-muted-foreground">Saved requirements could not be confirmed.</p>
            : !saved.configured ? <p className="text-muted-foreground">No extra sign-in requirements are saved for this app. Assignment is still required.</p>
            : <>
              <dl className="grid gap-2 sm:grid-cols-2">
                <div className="min-w-0 rounded-md border bg-card px-3 py-2.5"><dt className="text-xs font-medium text-muted-foreground">Multi-factor authentication</dt><dd className="mt-1 font-semibold">{saved.require_mfa ? "Required by this app" : "Not required by this app"}</dd></div>
                <div className="min-w-0 rounded-md border bg-card px-3 py-2.5"><dt className="text-xs font-medium text-muted-foreground">Recent sign-in</dt><dd className="mt-1 font-semibold">{saved.reauth_minutes ? `Within ${saved.reauth_minutes} minutes` : "Not required by this app"}</dd></div>
                <div className="min-w-0 rounded-md border bg-card px-3 py-2.5"><dt className="text-xs font-medium text-muted-foreground">Allowed networks</dt><dd className="mt-1 break-words font-medium">{zoneNames(saved.allowed_zone_ids, "No app allowlist")}</dd></div>
                <div className="min-w-0 rounded-md border bg-card px-3 py-2.5"><dt className="text-xs font-medium text-muted-foreground">Blocked networks</dt><dd className="mt-1 break-words font-medium">{zoneNames(saved.blocked_zone_ids, "None blocked by this app")}</dd></div>
              </dl>
              <p className="text-xs text-muted-foreground">Blocked networks take precedence over allowed networks. Assignment is still required.</p>
            </>}
        </section>
        {p && <>
          <section aria-label="Edit sign-in requirements" className="space-y-4 rounded-lg border p-3 sm:p-4">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h3 className="font-semibold">Edit sign-in requirements</h3>
              {dirty && <span className="rounded-full border bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">Unsaved changes</span>}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="flex min-w-0 items-center gap-2 rounded-md border p-3"><input className="shrink-0" type="checkbox" checked={p.require_mfa} onChange={(e) => setP({ ...p, require_mfa: e.target.checked })} data-testid="policy-mfa" /> <span className="min-w-0 break-words">Require multi-factor authentication</span></label>
              <div className="min-w-0 space-y-1 rounded-md border p-3"><label htmlFor="policy-reauth" className="font-medium">Require a recent sign-in</label>
                <select id="policy-reauth" className={fieldClass} value={p.reauth_minutes ?? 0} onChange={(e) => setP({ ...p, reauth_minutes: Number(e.target.value) || null })}>
                  {REAUTH.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select></div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {checks("allowed_zone_ids", "blocked_zone_ids", "Only allow these networks", "When none are ticked, any network is allowed.")}
              {checks("blocked_zone_ids", "allowed_zone_ids", "Always block these networks", "Blocking wins over allowing.")}
            </div>
            <div className="flex flex-wrap items-center gap-2 border-t pt-3"><SaveButton dirty={dirty} onClick={save} data-testid="policy-save">Save policy</SaveButton>{p.configured && <Button variant="outline" onClick={remove}>Remove policy</Button>}</div>
          </section>
          <PolicySimulator appId={appId} dirty={dirty} draft={{ require_mfa: p.require_mfa, reauth_minutes: p.reauth_minutes || null, allowed_zone_ids: p.allowed_zone_ids, blocked_zone_ids: p.blocked_zone_ids }} />
        </>}
      </CardContent>
    </Card>
  );
}
