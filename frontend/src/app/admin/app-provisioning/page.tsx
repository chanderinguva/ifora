"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge, PageHeader, fieldClass } from "@/components/bits";
import { http } from "@/lib/http";
import { DEFAULT_OPTIONS, type ProvApp, type ProvPreset } from "@/lib/provisioning";

import { connectionEvidence, matchesEvidence, recordedCount, type EvidenceFilter } from "@/lib/provisioning-evidence";

const evidenceFilters: { value: EvidenceFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "attention", label: "Needs attention" },
  { value: "not-tested", label: "Not tested" },
  { value: "enabled", label: "Enabled" },
  { value: "off", label: "Off" },
];
const countLabel = (count: number | null) => count === null ? "Unknown" : count;

function EvidenceCard({ a }: { a: ProvApp }) {
  const e = connectionEvidence(a);
  const outcome = e.test.state === "passed" ? "Last recorded test passed"
    : e.test.state === "failed" ? "Last recorded test failed"
    : e.test.state === "not-tested" ? "No recorded test result (not tested or reset)" : "Recorded test result unknown";
  const metrics = [
    { label: "Synced user links", value: e.synced },
    { label: "Queued / running tasks", value: e.queued },
    { label: "Failed tasks", value: e.failed },
    { label: "Error links", value: e.errors },
  ];
  return (
    <Link href={`/admin/app-provisioning/${a.id}`} prefetch={false} className="block min-w-0 rounded-lg border p-4 transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="min-w-0 break-words font-medium">{a.name}</h3>
        <Badge tone={e.enabled === true ? "info" : "neutral"}>{e.enabled === true ? "On" : e.enabled === false ? "Off" : "Setting unknown"}</Badge>
      </div>
      <div className="mt-1 break-all text-xs text-muted-foreground">{a.kind === "scim" ? "SCIM 2.0" : a.kind === "rest" ? "REST gateway" : "Connection type unknown"} · {typeof a.base_url === "string" && a.base_url.trim() ? a.base_url : "URL unknown"}</div>
      <div className="mt-3 space-y-3 rounded-md border bg-muted/20 p-3" data-testid="connection-evidence">
        <div className="space-y-1">
          <p className="text-sm font-medium break-words">{outcome}</p>
          {"timestamp" in e.test && <time dateTime={e.test.timestamp.iso} className="block break-words text-xs tabular-nums text-muted-foreground">{e.test.timestamp.label}</time>}
          {e.attention ? <Badge tone="bad">Needs attention</Badge>
            : e.noRecordedFailures ? <span className="block text-xs text-muted-foreground">No recorded failures in snapshot</span>
            : (e.test.state === "unknown" || e.failed === null || e.errors === null) && <span className="block text-xs text-muted-foreground">Evidence incomplete</span>}
        </div>
        <dl className="grid grid-cols-2 gap-3 border-t pt-3">
          {metrics.map((metric) => (
            <div key={metric.label} className="min-w-0">
              <dt className="text-xs text-muted-foreground break-words">{metric.label}</dt>
              <dd className="mt-0.5 break-words text-sm font-medium tabular-nums">{countLabel(metric.value)}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>{countLabel(recordedCount(a.assigned_users))} users, {countLabel(recordedCount(a.assigned_groups))} groups assigned</span>
        <span className="font-medium text-foreground">Review provisioning details →</span>
      </div>
    </Link>
  );
}

export default function ProvisioningApps() {
  const [apps, setApps] = useState<ProvApp[] | null>(null);
  const [listFailed, setListFailed] = useState(false);
  const [filter, setFilter] = useState<EvidenceFilter>("all");
  const [presets, setPresets] = useState<ProvPreset[]>([]);
  const [available, setAvailable] = useState(true);
  const [canWrite, setCanWrite] = useState(false);
  useEffect(() => { http<{ access: Record<string, string> }>("/me/admin-access").then((r) => setCanWrite(r.access.applications === "write")).catch(() => {}); }, []);
  const [preset, setPreset] = useState<ProvPreset | null>(null);
  const [form, setForm] = useState({ name: "", base_url: "", auth_type: "bearer", header_name: "", secret: "", client_id: "", token_url: "", scope: "", rest: "" });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let alive = true;
    http<{ items: ProvApp[] }>("/admin/provisioning-apps").then((r) => {
      if (!Array.isArray(r?.items) || r.items.some((a) => !a || !Number.isSafeInteger(a.id) || a.id <= 0 || typeof a.name !== "string")) {
        throw new Error("Invalid list");
      }
      if (alive) { setApps(r.items); setListFailed(false); }
    }).catch(() => { if (alive) { setApps(null); setListFailed(true); } });
    http<{ items: ProvPreset[]; available: boolean }>("/admin/provisioning-apps/presets").then((r) => {
      if (alive) { setPresets(r.items); setAvailable(r.available); }
    }).catch(() => {});
    return () => { alive = false; };
  }, []);

  function choose(p: ProvPreset) {
    setPreset(p);
    setForm({ name: "", base_url: "", auth_type: p.auth_type, header_name: "", secret: "", client_id: "", token_url: "", scope: "", rest: p.rest_config ? JSON.stringify(p.rest_config, null, 2) : "" });
  }

  async function create() {
    if (!preset) return;
    setMsg(null);
    try {
      let rest_config: unknown = null;
      if (preset.kind === "rest") {
        try { rest_config = JSON.parse(form.rest); } catch { throw new Error("The gateway operations are not valid JSON"); }
      }
      const created = await http<ProvApp>("/admin/provisioning-apps", { method: "POST", body: {
        name: form.name, kind: preset.kind, base_url: form.base_url, auth_type: form.auth_type,
        header_name: form.auth_type === "header" ? form.header_name : null, secret: form.secret,
        ...(form.auth_type === "oauth2" ? { client_id: form.client_id, token_url: form.token_url, scope: form.scope || null } : {}),
        options: { ...DEFAULT_OPTIONS, ...preset.options }, mapping: [], rest_config,
      } });
      window.location.href = `/admin/app-provisioning/${created.id}`;
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Failed" });
    }
  }

  const visibleApps = apps?.filter((a) => matchesEvidence(filter, connectionEvidence(a))) ?? [];
  return (
    <div>
      <PageHeader title="Provisioning apps">
        {available && canWrite && <Button onClick={() => setPreset(presets[0] ?? null)} data-testid="add-app"><Plus className="mr-1 h-4 w-4" /> Add application</Button>}
      </PageHeader>
      <p className="mb-4 max-w-3xl text-sm text-muted-foreground">
        Push users and groups from Ifora to the applications your people use. Applications with a SCIM 2.0 endpoint are provisioned directly;
        for applications with only a REST API, the gateway turns the same lifecycle (create, update, deactivate, delete) into the calls you describe.
        Assign users or groups to an application and it creates, updates and deactivates accounts automatically.
      </p>
      {!available && <Alert variant="destructive" className="mb-4"><AlertDescription>Provisioning apps are unavailable: RECIPE_ENCRYPTION_KEY is not configured on the server.</AlertDescription></Alert>}
      {msg && <Alert variant={msg.ok ? "default" : "destructive"} className="mb-4" role="status"><AlertDescription>{msg.text}</AlertDescription></Alert>}

      {preset && (
        <Card className="mb-6" data-testid="app-editor">
          <CardHeader><CardTitle>Add application</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              {presets.map((p) => (
                <button key={p.key} type="button" onClick={() => choose(p)} aria-pressed={preset.key === p.key}
                  className={`rounded-md border p-3 text-left text-sm hover:bg-accent ${preset.key === p.key ? "border-primary ring-1 ring-primary" : ""}`}>
                  <div className="font-medium">{p.name}</div>
                  <div className="text-xs text-muted-foreground">{p.description}</div>
                </button>
              ))}
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2"><Label htmlFor="a-name">Name</Label><Input id="a-name" maxLength={100} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
              <div className="space-y-2"><Label htmlFor="a-url">{preset.kind === "scim" ? "SCIM base URL" : "API base URL"} (https)</Label>
                <Input id="a-url" placeholder={preset.kind === "scim" ? "https://app.example.com/scim/v2" : "https://api.example.com"} value={form.base_url} onChange={(e) => setForm({ ...form, base_url: e.target.value })} /></div>
              <div className="space-y-2"><Label htmlFor="a-auth">Authentication</Label>
                <select id="a-auth" className={fieldClass} value={form.auth_type} onChange={(e) => setForm({ ...form, auth_type: e.target.value })}>
                  <option value="bearer">Bearer token</option><option value="basic">Basic (user:password)</option><option value="header">Custom header</option><option value="oauth2">OAuth2 client credentials</option>
                </select></div>
              {form.auth_type === "oauth2" && <>
                <div className="space-y-2"><Label htmlFor="a-cid">Client ID</Label><Input id="a-cid" value={form.client_id} onChange={(e) => setForm({ ...form, client_id: e.target.value })} /></div>
                <div className="space-y-2"><Label htmlFor="a-tok">Token URL (https)</Label><Input id="a-tok" placeholder="https://auth.example.com/oauth/token" value={form.token_url} onChange={(e) => setForm({ ...form, token_url: e.target.value })} /></div>
                <div className="space-y-2"><Label htmlFor="a-scope">Scope (optional)</Label><Input id="a-scope" value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value })} /></div></>}
              {form.auth_type === "header" && <div className="space-y-2"><Label htmlFor="a-hdr">Header name</Label><Input id="a-hdr" placeholder="X-API-Key" value={form.header_name} onChange={(e) => setForm({ ...form, header_name: e.target.value })} /></div>}
              <div className="space-y-2"><Label htmlFor="a-secret">{form.auth_type === "basic" ? "user:password" : form.auth_type === "header" ? "Header value" : form.auth_type === "oauth2" ? "Client secret" : "Token"}</Label>
                <Input id="a-secret" type="password" autoComplete="off" value={form.secret} onChange={(e) => setForm({ ...form, secret: e.target.value })} /></div>
            </div>
            {preset.kind === "rest" && (
              <div className="space-y-2">
                <Label htmlFor="a-rest">Gateway operations (JSON)</Label>
                <textarea id="a-rest" rows={14} spellCheck={false} className={`${fieldClass} h-auto font-mono text-xs`} value={form.rest} onChange={(e) => setForm({ ...form, rest: e.target.value })} />
                <p className="text-xs text-muted-foreground">Placeholders like <code>{"{{userName}}"}</code>, <code>{"{{name.givenName}}"}</code>, <code>{"{{active}}"}</code> and <code>{"{{id}}"}</code> (the app&apos;s own id) are filled in. Paths stay on the base URL&apos;s host.</p>
              </div>
            )}
            <p className="text-xs text-muted-foreground">The credential is stored encrypted and never shown again. You can test the connection before anything is sent.</p>
            <div className="flex gap-2">
              <Button disabled={!form.name.trim() || !form.base_url.trim() || !form.secret} onClick={create}>Create</Button>
              <Button variant="ghost" onClick={() => setPreset(null)}>Cancel</Button>
            </div>
          </CardContent>
        </Card>
      )}

      <section aria-labelledby="connection-evidence-heading" className="space-y-4">
        <div>
          <h2 id="connection-evidence-heading" className="text-lg font-medium tracking-tight">Connection evidence</h2>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">Last saved connection test and recorded task/link counts; not continuous monitoring or a live connection check.</p>
        </div>
        {listFailed ? (
          <Alert variant="destructive" role="status"><AlertDescription>Could not load provisioning apps. Connection evidence is unavailable.</AlertDescription></Alert>
        ) : apps === null ? (
          <p className="text-sm text-muted-foreground" role="status">Loading…</p>
        ) : apps.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="no-apps">No applications yet.</p>
        ) : (
          <>
            <div role="group" aria-label="Filter connection evidence" className="flex flex-wrap gap-2">
              {evidenceFilters.map(({ value, label }) => (
                <Button key={value} type="button" size="sm" variant={filter === value ? "default" : "outline"} aria-pressed={filter === value}
                  onClick={() => setFilter(value)}>
                  {label} <span className="ml-1.5 tabular-nums">{apps.filter((a) => matchesEvidence(value, connectionEvidence(a))).length}</span>
                </Button>
              ))}
            </div>
            <p className="text-sm text-muted-foreground" role="status">{visibleApps.length} of {apps.length} loaded apps</p>
            {visibleApps.length === 0 ? (
              <p className="rounded-lg border p-4 text-sm text-muted-foreground">No applications match this filter.</p>
            ) : (
              <div className="grid gap-4 xl:grid-cols-2" data-testid="app-list">
                {visibleApps.map((a) => <EvidenceCard key={a.id} a={a} />)}
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
