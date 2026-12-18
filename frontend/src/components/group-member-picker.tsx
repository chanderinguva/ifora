"use client";

import { useEffect, useRef, useState } from "react";
import { fieldClass } from "@/components/bits";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { http, qs, type Page } from "@/lib/http";
import type { User } from "@/lib/types";

const PAGE_SIZE = 25;
type Status = "active" | "staged";
type Result = { key: string; page: Page<User> | null };

export function GroupMemberPicker({ stagedAllowed = false, memberIds, onAdd }: {
  stagedAllowed?: boolean;
  memberIds: ReadonlySet<number>;
  onAdd: (userId: number, status: Status) => Promise<void>;
}) {
  const [mode, setMode] = useState<Status>("active");
  const status = stagedAllowed ? mode : "active";
  const [query, setQuery] = useState("");
  const [startIndex, setStartIndex] = useState(1);
  const [retry, setRetry] = useState(0);
  const [selected, setSelected] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [adding, setAdding] = useState(false);
  const inFlightAdd = useRef(false);
  const term = query.trim();
  const path = `/admin/users${qs({ status, q: term || undefined, count: PAGE_SIZE, startIndex })}`;
  const key = `${path}:${retry}`;

  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      http<Page<User>>(path).then(
        (page) => { if (current) setResult({ key, page }); },
        () => { if (current) setResult({ key, page: null }); },
      );
    }, term ? 250 : 0);
    return () => { current = false; clearTimeout(timer); };
  }, [key, path, term]);

  const current = result?.key === key ? result : null;
  const page = current?.page;
  const rows = page?.Resources.filter((user) => user.status === status && !memberIds.has(user.id)) ?? [];
  const userId = rows.find((user) => String(user.id) === selected)?.id;
  const hasNext = page && startIndex + PAGE_SIZE <= page.totalResults;
  const changePage = (index: number) => { setStartIndex(index); setSelected(""); setRetry((value) => value + 1); };

  async function add() {
    if (userId === undefined || inFlightAdd.current) return;
    inFlightAdd.current = true;
    setAdding(true);
    try {
      await onAdd(userId, status);
      setSelected("");
    } finally {
      inFlightAdd.current = false;
      setAdding(false);
    }
  }

  return (
    <div role="group" aria-label="Add a group member" className="space-y-2">
      {stagedAllowed && (
        <div role="group" aria-label="Candidate status" className="flex flex-wrap gap-2">
          {(["active", "staged"] as const).map((value) => (
            <Button key={value} type="button" size="sm" disabled={adding} aria-pressed={status === value}
              variant={status === value ? "default" : "outline"}
              onClick={() => { if (value !== status) { setMode(value); changePage(1); } }}>
              {value === "active" ? "Active" : "Staged"}
            </Button>
          ))}
        </div>
      )}
      <Input type="search" aria-label="Search users to add" placeholder="Search by name, email or username"
        maxLength={100} disabled={adding} value={query}
        onChange={(event) => { setQuery(event.target.value); changePage(1); }} />
      {status === "staged" && <p className="text-sm text-muted-foreground">Adding a staged user does not activate the account or send an invitation. Configured membership automation still runs as usual.</p>}
      <div className="flex flex-wrap gap-2">
        <select aria-label="User to add" className={fieldClass + " min-w-0 max-w-full"} value={userId === undefined ? "" : selected}
          disabled={adding || !rows.length} onChange={(event) => setSelected(event.target.value)}>
          <option value="">Select a user to add…</option>
          {rows.map((user) => <option key={user.id} value={user.id}>{user.first_name} {user.last_name} ({user.email})</option>)}
        </select>
        <Button type="button" disabled={adding || userId === undefined} onClick={() => void add()}>Add</Button>
      </div>
      <p role="status" className="text-sm text-muted-foreground">
        {!current ? "Loading users…" : !page ? "Could not load users." : !rows.length ? "No eligible users on this page." : ""}
      </p>
      {current && !page && <Button type="button" variant="outline" size="sm" onClick={() => setRetry((value) => value + 1)}>Retry search</Button>}
      {page && (startIndex > 1 || hasNext) && (
        <div role="group" aria-label="Candidate pages" className="flex flex-wrap items-center gap-2 text-sm">
          <Button type="button" size="sm" variant="outline" disabled={adding || startIndex === 1}
            onClick={() => changePage(startIndex - PAGE_SIZE)}>Previous page</Button>
          <span>Page {Math.floor((startIndex - 1) / PAGE_SIZE) + 1}</span>
          <Button type="button" size="sm" variant="outline" disabled={adding || !hasNext}
            onClick={() => changePage(startIndex + PAGE_SIZE)}>Next page</Button>
        </div>
      )}
    </div>
  );
}
