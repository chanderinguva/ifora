"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge, PageHeader, td, th } from "@/components/bits";
import { useDirty } from "@/lib/use-dirty";
import { SaveButton } from "@/components/save-button";
import { GroupMetadataFields, metaBody, metaFromGroup, type Meta } from "@/components/group-metadata";
import { GroupRolesCard } from "@/components/group-roles-card";
import { GroupCsvPreview } from "@/components/group-csv-preview";
import { GroupMemberPicker } from "@/components/group-member-picker";
import { ApiError, http } from "@/lib/http";
import type { Group } from "@/lib/types";

export default function GroupDetail() {
  const { id } = useParams<{ id: string }>();
  return <GroupDetailContent key={id} id={id} />;
}

function GroupDetailContent({ id }: { id: string }) {
  const router = useRouter();
  const [group, setGroup] = useState<Group | null>(null);
  const [form, setForm] = useState({ name: "", description: "" });
  const [meta, setMeta] = useState<Meta | null>(null);
  const [refreshingEligibility, setRefreshingEligibility] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const { dirty, markClean } = useDirty({ form, meta }, group !== null && meta !== null);
  const apply = useCallback((g: Group) => {
    markClean();
    setGroup(g);
    setForm({ name: g.name, description: g.description ?? "" });
    setMeta(metaFromGroup(g));
  }, [markClean]);

  useEffect(() => {
    let current = true;
    http<Group>(`/admin/groups/${id}`).then((value) => { if (current) apply(value); })
      .catch((e) => { if (current) setMsg({ ok: false, text: e.message }); });
    return () => { current = false; };
  }, [id, apply]);

  function applyMutation(value: Group) {
    apply(value);
    if (typeof group?.member_csv_preview_eligible !== "boolean") return;
    void http<Group>(`/admin/groups/${id}`).then((fresh) => {
      setGroup((current) => current === value ? fresh : current);
    }).catch(() => {});
  }

  async function run(fn: () => Promise<unknown>, ok: string) {
    setMsg(null);
    try {
      await fn();
      setMsg({ ok: true, text: ok });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Failed" });
    }
  }

  if (!group || String(group.id) !== id) return <div className="text-sm text-muted-foreground">{msg ? msg.text : "Loading…"}</div>;

  const memberIds = new Set((group.members ?? []).map((m) => m.id));
  const stagedAllowed = !group.is_system_group && group.staged_member_picker_eligible === true && !refreshingEligibility;
  async function addMember(userId: number, status: "active" | "staged") {
    if (status === "staged" && !stagedAllowed) return;
    await run(async () => {
      try {
        applyMutation(await http<Group>(`/admin/groups/${id}/members`, {
          method: "POST",
          body: { user_id: userId, ...(status === "staged" ? { staged_picker: true } : {}) },
        }));
      } catch (error) {
        if (status !== "staged" || !(error instanceof ApiError) || ![403, 409].includes(error.status)) throw error;
        setRefreshingEligibility(true);
        setGroup((current) => current && String(current.id) === id ? { ...current, staged_member_picker_eligible: false } : current);
        try {
          const refreshed = await http<Group>(`/admin/groups/${id}`);
          setGroup((current) => current && String(current.id) === id ? refreshed : current);
        } catch {
          // Keep the staged picker closed if the server cannot confirm eligibility.
        } finally {
          setRefreshingEligibility(false);
        }
        throw new Error("The staged user was not added. Review current membership and group eligibility before trying again.");
      }
    }, "Member added");
  }

  return (
    <div className="max-w-3xl">
      <PageHeader title={group.name}>
        <Link href="/admin/groups" className="text-sm underline-offset-4 hover:underline">← All groups</Link>
      </PageHeader>
      {group.is_system_group && <div className="mb-4"><Badge>system group (read-only)</Badge></div>}
      {msg && (
        <Alert variant={msg.ok ? "default" : "destructive"} className="mb-4" role="status"><AlertDescription>{msg.text}</AlertDescription></Alert>
      )}

      <Card className="mb-6">
        <CardHeader><CardTitle>Details</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="gname">Name</Label>
            <Input id="gname" disabled={group.is_system_group} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="gdesc">Description</Label>
            <Input id="gdesc" disabled={group.is_system_group} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </div>
          {meta && <GroupMetadataFields value={meta} onChange={setMeta} disabled={group.is_system_group} />}
          <SaveButton dirty={dirty} disabled={group.is_system_group} onClick={() => run(async () => applyMutation(await http<Group>(`/admin/groups/${id}`, { method: "PATCH", body: { ...form, ...(meta ? metaBody(meta) : {}) } })), "Saved")}>
            Save changes
          </SaveButton>
        </CardContent>
      </Card>

      {!group.is_system_group && <GroupRolesCard groupId={group.id} groupType={group.type} members={group.members?.length ?? 0} />}

      <Card className="mb-6">
        <CardHeader><CardTitle>Members ({group.members?.length ?? 0})</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          {refreshingEligibility ? <p role="status" className="text-sm text-muted-foreground">Refreshing group membership…</p> : (
            <GroupMemberPicker key={String(stagedAllowed)} stagedAllowed={stagedAllowed} memberIds={memberIds} onAdd={addMember} />
          )}
          {!group.is_system_group && group.member_csv_preview_eligible === true && <GroupCsvPreview key={group.id} groupId={group.id} />}
          <table className="w-full" data-testid="members-table">
            <thead className="border-b"><tr><th className={th}>Name</th><th className={th}>Email</th><th className={th}></th></tr></thead>
            <tbody>
              {group.members?.map((m) => (
                <tr key={m.id} className="border-b last:border-0">
                  <td className={td}>{m.first_name} {m.last_name}</td>
                  <td className={td}>{m.email} {m.via_rule != null && <Badge tone="info">via rule</Badge>}</td>
                  <td className={td + " text-right"}>
                    <Button size="sm" variant="outline" disabled={m.via_rule != null} title={m.via_rule != null ? "Managed by a group rule" : undefined} onClick={() => run(async () => applyMutation(await http<Group>(`/admin/groups/${id}/members/${m.id}`, { method: "DELETE" })), "Member removed")}>
                      Remove
                    </Button>
                  </td>
                </tr>
              ))}
              {group.members?.length === 0 && <tr><td className={td} colSpan={3}>No members yet.</td></tr>}
            </tbody>
          </table>
        </CardContent>
      </Card>

      {!group.is_system_group && (
        <Card className="border-destructive/50">
          <CardHeader><CardTitle>Danger zone</CardTitle></CardHeader>
          <CardContent>
            <Button
              variant="destructive"
              onClick={async () => {
                if (!confirm(`Delete group "${group.name}"? Members are not deleted.`)) return;
                try {
                  await http(`/admin/groups/${id}`, { method: "DELETE" });
                  router.replace("/admin/groups");
                } catch (e) {
                  setMsg({ ok: false, text: e instanceof Error ? e.message : "Failed" });
                }
              }}
            >
              Delete group
            </Button>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
