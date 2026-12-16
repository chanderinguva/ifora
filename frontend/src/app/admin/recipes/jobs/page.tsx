"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent } from "@/components/ui/card";
import { Badge, PageHeader, Pager, fieldClass, fmt, td, th } from "@/components/bits";
import { JobView, RecipeTabs } from "@/components/recipe-bits";
import { http, pageQs, qs, type Page } from "@/lib/http";
import { statusTone, type Job, type RecipeSummary } from "@/lib/recipes";

function JobStatus({ job }: { job: Job }) {
  const waiting = job.status === "waiting";
  const approvalPending = waiting && job.mode === "live" && job.approval?.decision === null;
  const label = approvalPending ? "Needs approval" : waiting ? "Waiting to resume" : job.status;
  const time = approvalPending ? job.approval?.expires_at : waiting ? job.next_run_at : null;

  return (
    <>
      <Badge tone={statusTone(job.status)}>{label}</Badge>
      {time && <time dateTime={time} className="mt-1 block text-xs text-muted-foreground">
        {approvalPending ? "Deadline: " : "Next check: "}{fmt(time)}
      </time>}
    </>
  );
}

export default function JobHistoryPage() {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [recipeId, setRecipeId] = useState("");
  const [data, setData] = useState<Page<Job> | null>(null);
  const [recipes, setRecipes] = useState<RecipeSummary[]>([]);
  const [open, setOpen] = useState<Job | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [worker, setWorker] = useState<{ worker_running: boolean; worker_last_seen: string | null } | null>(null);

  const load = useCallback(() => {
    http<Page<Job>>(`/admin/recipes/jobs${qs({ ...pageQs(page, 20), status, recipe_id: recipeId })}`)
      .then(setData).catch((e) => setErr(e.message));
  }, [page, status, recipeId]);
  useEffect(load, [load]);
  useEffect(() => { const id = new URLSearchParams(window.location.search).get("recipe_id"); if (id && /^\d+$/.test(id)) setRecipeId(id); }, []);
  useEffect(() => { http<{ worker_running: boolean; worker_last_seen: string | null }>("/admin/recipes/status").then(setWorker).catch(() => {}); }, []);
  async function act(path: string, ok: string) {
    setErr(null); setNote(null);
    try { await http(path, { method: "POST" }); setNote(ok); load(); } catch (e) { setErr(e instanceof Error ? e.message : "Failed"); }
  }
  useEffect(() => { http<{ items: RecipeSummary[] }>("/admin/recipes").then((r) => setRecipes(r.items)).catch(() => {}); }, []);

  return (
    <div>
      <PageHeader title="Recipes" />
      <RecipeTabs />
      <div className="mb-4 flex flex-wrap gap-2">
        <select aria-label="Filter by recipe" className={fieldClass + " !w-56"} value={recipeId} onChange={(e) => { setPage(1); setRecipeId(e.target.value); }}>
          <option value="">All recipes</option>
          {recipes.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
        <select aria-label="Filter by status" className={fieldClass + " !w-44"} value={status} onChange={(e) => { setPage(1); setStatus(e.target.value); }}>
          <option value="">Any status</option>
          {["queued", "running", "waiting", "succeeded", "failed", "cancelled"].map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <button className="rounded border px-3 text-sm" onClick={load}>Refresh</button>
      </div>
      {worker && !worker.worker_running && (
        <Alert variant="warning" className="mb-4" data-testid="worker-warning"><AlertDescription>
          No recipe worker has reported in{worker.worker_last_seen ? ` since ${fmt(worker.worker_last_seen)}` : ""}. Queued jobs wait until one runs (<code>docker compose up -d recipes-worker</code>).
        </AlertDescription></Alert>
      )}
      {note && <Alert className="mb-4" role="status"><AlertDescription>{note}</AlertDescription></Alert>}
      {err && <Alert variant="destructive" className="mb-4"><AlertDescription>{err}</AlertDescription></Alert>}
      <Card><CardContent className="overflow-x-auto p-0">
        <table className="w-full" data-testid="jobs-table">
          <thead className="border-b"><tr><th className={th}>Job</th><th className={th}>Recipe</th><th className={th}>Version / mode</th><th className={th}>Trigger</th><th className={th}>Status</th><th className={th}>Started</th><th className={th}></th></tr></thead>
          <tbody>
            {data?.Resources.map((j) => (
              <tr key={j.id} className="border-b last:border-0">
                <td className={td}>#{j.id}{j.mode === "dry_run" ? " (test)" : ""}{j.rerun_of ? ` (re-run of #${j.rerun_of})` : ""}</td>
                <td className={td}>{j.recipe_name ?? j.recipe_id}</td>
                <td className={td}>{j.mode === "dry_run" ? "Draft validation" : `Published v${j.version ?? "?"}`}</td><td className={td}>{j.trigger_type}</td>
                <td className={td}><JobStatus job={j} /></td>
                <td className={td}>{fmt(j.created_at)}</td>
                <td className={td + " space-x-3 text-right"}>
                  {j.mode === "live" && (j.status === "failed" || j.status === "cancelled") && (
                    <button className="underline underline-offset-4" onClick={() => { if (confirm("Run this job again? Steps that already took effect (HTTP calls, changes) will happen again.")) act(`/admin/recipes/jobs/${j.id}/rerun`, `Job #${j.id} queued again`); }}>Re-run</button>
                  )}
                  {j.mode === "live" && j.status === "waiting" && (
                    <>
                      <button className="underline underline-offset-4" onClick={() => act(`/admin/recipes/jobs/${j.id}/approve`, `Job #${j.id} approved`)}>Approve</button>
                      <button className="underline underline-offset-4" onClick={() => act(`/admin/recipes/jobs/${j.id}/deny`, `Job #${j.id} denied`)}>Deny</button>
                    </>
                  )}
                  {j.mode === "live" && (j.status === "queued" || j.status === "running" || j.status === "waiting") && !j.cancel_requested && (
                    <button className="underline underline-offset-4" onClick={() => act(`/admin/recipes/jobs/${j.id}/cancel`, `Job #${j.id} will stop`)}>Cancel</button>
                  )}
                  <button className="underline underline-offset-4" onClick={() => http<Job>(`/admin/recipes/jobs/${j.id}`).then(setOpen).catch((e) => setErr(e.message))}>Details</button></td>
              </tr>
            ))}
            {data && data.Resources.length === 0 && <tr><td className={td} colSpan={7}>No jobs yet.</td></tr>}
          </tbody>
        </table>
      </CardContent></Card>
      {data && <Pager page={page} pageSize={20} total={data.totalResults} onPage={setPage} />}
      {open && (
        <Card className="mt-6"><CardContent className="space-y-3 pt-6">
          <div className="flex items-center justify-between"><h2 className="font-semibold">Job #{open.id} · {open.recipe_name}</h2><button className="text-sm underline" onClick={() => setOpen(null)}>Close</button></div>
          <JobView job={open} />
        </CardContent></Card>
      )}
    </div>
  );
}
