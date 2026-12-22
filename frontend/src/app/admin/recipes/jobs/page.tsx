"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent } from "@/components/ui/card";
import { Badge, PageHeader, Pager, selectFieldClass, fmt, td, th } from "@/components/bits";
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

const JOB_HISTORY_PATH = "/admin/recipes/jobs";

function selectedJobFromUrl(): number | null {
  const values = new URLSearchParams(window.location.search).getAll("job_id");
  if (values.length !== 1 || !/^[0-9]{1,10}$/.test(values[0])) return null;
  const id = Number(values[0]);
  return id > 0 && id <= 2_147_483_647 ? id : null;
}

function LinkedJobDetails({ jobId, onClose }: { jobId: number; onClose: () => void }) {
  const [detail, setDetail] = useState<Job | "unavailable" | null>(null);
  const [copyStatus, setCopyStatus] = useState("");

  useEffect(() => {
    let current = true;
    http<Job>(`/admin/recipes/jobs/${jobId}`).then(
      (job) => { if (current) setDetail(job.id === jobId ? job : "unavailable"); },
      () => { if (current) setDetail("unavailable"); },
    );
    return () => { current = false; };
  }, [jobId]);

  async function copyLink() {
    try {
      const link = new URL(JOB_HISTORY_PATH, window.location.origin);
      link.searchParams.set("job_id", String(jobId));
      await navigator.clipboard.writeText(link.href);
      setCopyStatus("Job link copied.");
    } catch {
      setCopyStatus("Couldn’t copy the job link. Try again.");
    }
  }

  return (
    <Card className="mt-6"><CardContent className="space-y-3 pt-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">
          {detail && detail !== "unavailable" ? `Job #${detail.id} · ${detail.recipe_name}` : "Job details"}
        </h2>
        <div className="flex flex-wrap gap-3">
          {detail && detail !== "unavailable" && <button type="button" className="text-sm underline" onClick={copyLink}>Copy job link</button>}
          <button type="button" className="text-sm underline" onClick={onClose}>Close</button>
        </div>
      </div>
      {detail === "unavailable" ? <p role="status">Job details unavailable</p>
        : detail ? <JobView job={detail} /> : <p role="status">Loading job details…</p>}
      {copyStatus && <p role="status" className="text-sm">{copyStatus}</p>}
    </CardContent></Card>
  );
}

export default function JobHistoryPage() {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [recipeId, setRecipeId] = useState("");
  const [data, setData] = useState<Page<Job> | null>(null);
  const [recipes, setRecipes] = useState<RecipeSummary[]>([]);
  const [selectedJob, setSelectedJob] = useState<number | null>(null);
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
  useEffect(() => {
    const syncSelection = () => setSelectedJob(selectedJobFromUrl());
    syncSelection();
    window.addEventListener("popstate", syncSelection);
    return () => window.removeEventListener("popstate", syncSelection);
  }, []);

  function selectJob(id: number | null) {
    const url = new URL(window.location.href);
    if (id === null) {
      url.searchParams.delete("job_id");
      window.history.replaceState(null, "", url);
    } else {
      url.searchParams.set("job_id", String(id));
      if (url.href !== window.location.href) window.history.pushState(null, "", url);
    }
    setSelectedJob(id);
  }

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
        <select aria-label="Filter by recipe" className={selectFieldClass + " !w-56"} value={recipeId} onChange={(e) => { setPage(1); setRecipeId(e.target.value); }}>
          <option value="">All recipes</option>
          {recipes.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
        <select aria-label="Filter by status" className={selectFieldClass + " !w-44"} value={status} onChange={(e) => { setPage(1); setStatus(e.target.value); }}>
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
                <td className={td}>{j.started_at ? <time dateTime={j.started_at}>{fmt(j.started_at)}</time> : "Not started"}</td>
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
                  <button className="underline underline-offset-4" onClick={() => selectJob(j.id)}>Details</button></td>
              </tr>
            ))}
            {data && data.Resources.length === 0 && <tr><td className={td} colSpan={7}>No jobs yet.</td></tr>}
          </tbody>
        </table>
      </CardContent></Card>
      {data && <Pager page={page} pageSize={20} total={data.totalResults} onPage={setPage} />}
      {selectedJob !== null && <LinkedJobDetails key={selectedJob} jobId={selectedJob} onClose={() => selectJob(null)} />}
    </div>
  );
}
