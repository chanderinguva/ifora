"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { AppIcon } from "@/components/app-icon";
import { Badge, PageHeader, mono, td, th, tr } from "@/components/bits";
import { http, qs } from "@/lib/http";
import { type AppSummary } from "@/lib/applications";
import { connectionSetup, readApplicationRows, SETUP_FILTERS, type SetupFilter } from "@/lib/application-connection-health";

type LoadResult = { revision: number; items: AppSummary[] | "error" };

export default function Applications() {
  const router = useRouter();
  const [result, setResult] = useState<LoadResult | null>(null);
  const [{ q, revision }, setSearch] = useState({ q: "", revision: 0 });
  const [filter, setFilter] = useState<SetupFilter>("all");

  useEffect(() => {
    let current = true;
    http<unknown>(`/admin/applications${qs({ q })}`).then(
      (response) => { if (current) setResult({ revision, items: readApplicationRows(response) ?? "error" }); },
      () => { if (current) setResult({ revision, items: "error" }); },
    );
    return () => { current = false; };
  }, [q, revision]);

  const current = result?.revision === revision ? result.items : null;
  const items = Array.isArray(current) ? current : null;
  // Retain already-loaded rows during a new server search, hidden until its own result arrives.
  // Overlapping rows retain keyed AppIcon components without extra icon requests.
  const retained = Array.isArray(result?.items) ? result.items : [];
  const rows = retained.map((app) => ({ app, setup: connectionSetup(app) }));
  const matches = (category: SetupFilter) => filter === "all" || category === filter;
  const matchingCount = rows.filter(({ setup }) => matches(setup.category)).length;

  return (
    <div className="min-w-0">
      <PageHeader title="Applications">
        <Button onClick={() => router.push("/admin/applications/new")} data-testid="add-app"><Plus className="mr-1 h-4 w-4" /> Create app integration</Button>
      </PageHeader>
      <p className="mb-4 max-w-2xl text-sm text-muted-foreground">
        One application holds who may use it (users and groups). Attach a sign-on method (a bookmark or an OpenID Connect client) and, optionally, outbound provisioning to it.
      </p>

      <section aria-labelledby="connection-setup-title" className="mb-4 min-w-0 rounded-xl border bg-card p-4">
        <h2 id="connection-setup-title" className="font-semibold">Connection setup</h2>
        <p className="mt-1 text-sm text-muted-foreground">Configuration evidence, not a live connection test. Counts describe the current search results (up to 500 returned applications), not the whole tenant.</p>
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5" role="group" aria-label="Filter connection setup">
          {SETUP_FILTERS.map(({ value, label }) => (
            <button type="button" key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}
              className={`min-w-0 rounded-lg border p-3 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${filter === value ? "border-primary bg-accent" : "hover:bg-muted/50"}`}>
              <span className="block text-lg font-semibold tabular-nums">{items === null ? "—" : value === "all" ? rows.length : rows.filter(({ setup }) => setup.category === value).length}</span>
              <span className="block font-medium">{label}</span>
            </button>
          ))}
        </div>
        <label className="mt-4 block max-w-xs space-y-1 text-sm font-medium">
          <span>Search applications</span>
          <Input aria-label="Search applications" placeholder="Search" value={q} onChange={(e) => { const value = e.target.value; if (value !== q) setSearch((prev) => ({ q: value, revision: prev.revision + 1 })); }} />
        </label>
        {items !== null && <p role="status" className="mt-3 text-sm text-muted-foreground">Showing {matchingCount} of {rows.length} returned applications. Assignment counts are direct records, not effective users or entitlements.</p>}
      </section>

      {current === "error" && <Alert variant="destructive" className="mb-4"><AlertDescription>Could not load application setup. No current results are available.</AlertDescription></Alert>}
      <Card className="min-w-0 overflow-hidden"><CardContent className="p-0">
        <p className="border-b px-4 py-2 text-xs text-muted-foreground lg:hidden">Scroll the table horizontally to see all setup columns.</p>
        <div role="region" aria-label="Application connection setup results" tabIndex={0}
          className="overflow-x-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
          <table className="w-full min-w-[54rem]" data-testid="apps-table">
            <thead className="border-b bg-muted/40"><tr>
              <th className={th} scope="col">Name</th><th className={th} scope="col">Sign-on setup</th><th className={th} scope="col">Provisioning setting</th>
              <th className={th} scope="col">Assignment records</th><th className={th} scope="col">App status</th><th className={th} scope="col">Review</th>
            </tr></thead>
            <tbody>
              {rows.map(({ app: a, setup }) => {
                const name = a.name.trim() ? a.name : `Unnamed application (#${a.id})`;
                return (
                // Keep existing icon components mounted during local filtering: toggling visibility must not re-fetch icons.
                <tr key={a.id} className={tr} hidden={items === null || !matches(setup.category)}>
                  <td className={td + " font-medium min-w-[10rem]"}>
                    <Link prefetch={false} className="flex items-center gap-3 rounded-md outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" href={`/admin/applications/${a.id}`}>
                      <AppIcon path={`/admin/applications/${a.id}/icon`} name={name} hasIcon={a.has_icon === true} size={28} />
                      <span className="break-words underline-offset-4">{name}</span>
                    </Link>
                  </td>
                  <td className={td + " min-w-[11rem]"}>
                    <span className="block font-medium">{setup.signOn.method}</span>
                    <span className="mt-1 block text-xs text-muted-foreground">{setup.signOn.detail}</span>
                  </td>
                  <td className={td}><Badge>{setup.provisioning.label}</Badge></td>
                  <td className={td + " min-w-[10rem]"}>
                    <span className={mono + " block"}>{setup.userRecords === null ? "User records unknown" : `${setup.userRecords} user record${setup.userRecords === 1 ? "" : "s"}`}</span>
                    <span className={mono + " block"}>{setup.groupRecords === null ? "Group records unknown" : `${setup.groupRecords} group record${setup.groupRecords === 1 ? "" : "s"}`}</span>
                    <span className="mt-1 block text-xs text-muted-foreground">{setup.assignmentRequired === true ? "Assignment required" : setup.assignmentRequired === false ? "Assignment not required" : "Assignment setting unknown"}</span>
                    {setup.noAssignmentRecords && <span className="mt-1 block text-xs font-medium text-foreground">No assignment records</span>}
                  </td>
                  <td className={td}>
                    <Badge>{setup.active === true ? "Active" : setup.active === false ? "Inactive" : "Status unknown"}</Badge>
                    <span className="mt-1 block text-xs text-muted-foreground">{setup.visible === true ? "Visible" : setup.visible === false ? "Hidden" : "Visibility unknown"}</span>
                  </td>
                  <td className={td + " min-w-[10rem]"}>
                    <Badge tone={setup.category === "needs-setup" ? "bad" : "neutral"}>{setup.category === "inactive-na" ? (setup.active === false ? "Inactive" : "Sign-on N/A") : SETUP_FILTERS.find(({ value }) => value === setup.category)?.label}</Badge>
                    <span className="mt-1 block text-xs text-muted-foreground">Open app, then {setup.sections.join(" · ")}</span>
                  </td>
                </tr>
                );
              })}
              {current === null && <tr><td className={td} colSpan={6}><span role="status">Loading applications…</span></td></tr>}
              {items !== null && rows.length === 0 && <tr><td className={td} colSpan={6}>{q ? "No applications match this search." : "No applications yet."}</td></tr>}
              {items !== null && rows.length > 0 && matchingCount === 0 && <tr><td className={td} colSpan={6}>No applications match this setup filter.</td></tr>}
            </tbody>
          </table>
        </div>
      </CardContent></Card>
    </div>
  );
}
