"use client";

import { PasswordRules } from "@/components/password-rules";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge, PageHeader, fmt } from "@/components/bits";
import { Avatar } from "@/components/avatar";
import { useCurrentUser } from "@/components/auth-guard";
import { http } from "@/lib/http";
import { compact, useDirty } from "@/lib/use-dirty";
import { SaveButton } from "@/components/save-button";
import { UserActivity, UserApplications } from "@/components/user-tabs";
import { UserGroupsAndRoles } from "@/components/user-access";
import { AttrField, fromApi, toApi } from "@/components/attr-field";
import { USER_STATUSES, statusTone, type ProfileAttribute, type User } from "@/lib/types";


export default function UserDetail() {
  const { id } = useParams<{ id: string }>();
  const me = useCurrentUser();
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [issuedCode, setIssuedCode] = useState<string | null>(null);
  const [canWrite, setCanWrite] = useState<boolean | null>(null); // does this administrator's role allow changing users?
  const [form, setForm] = useState({ first_name: "", last_name: "", email: "" });
  const [schema, setSchema] = useState<ProfileAttribute[]>([]);
  const [attrs, setAttrs] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { http<{ access: Record<string, string> }>("/me/admin-access").then((r) => setCanWrite(r.access.users === "write")).catch(() => setCanWrite(false)); }, []);
  const [tab, setTab] = useState<"profile" | "access" | "applications" | "activity">("profile");
  const [newPw, setNewPw] = useState("");
  const [requireChange, setRequireChange] = useState(false);

  const { dirty, markClean } = useDirty({ form, attrs: compact(attrs) }, user !== null);
  const apply = useCallback((u: User) => {
    setUser(u);
    markClean();
    setForm({ first_name: u.first_name, last_name: u.last_name, email: u.email });
    setAttrs(Object.fromEntries(Object.entries(u.profile_attributes ?? {}).map(([k, v]) => [k, fromApi(v)])));
  }, [markClean]);

  useEffect(() => {
    http<{ items: ProfileAttribute[] }>("/admin/profile-attributes").then((r) => setSchema(r.items)).catch(() => {});
    http<User>(`/admin/users/${id}`).then(apply).catch((e) => setMsg({ ok: false, text: e.message }));
  }, [id, apply]);

  async function run(fn: () => Promise<unknown>, okText: string) {
    setMsg(null);
    try {
      await fn();
      setMsg({ ok: true, text: okText });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Failed" });
    }
  }

  if (!user) return <div className="text-sm text-muted-foreground">{msg ? msg.text : "Loading…"}</div>;

  const roleReadOnly = !me.is_super_admin && canWrite === false;
  const protectedTarget = user.is_super_admin || (user.is_admin && !me.is_super_admin) || roleReadOnly;
  const isSelf = user.id === me.id;

  const resetPw = () =>
    run(async () => {
      await http(`/admin/users/${id}/password`, { method: "POST", body: { new_password: newPw, require_change: requireChange } });
      setNewPw("");
    }, "Password reset; all of the user's sessions were ended");

  const save = () =>
    run(async () => {
      const profile_attributes: Record<string, string | number | boolean> = {};
      for (const a of schema) {
        const v = toApi(a, attrs[a.key] ?? "");
        if (v !== null) profile_attributes[a.key] = v;
      }
      apply(await http<User>(`/admin/users/${id}`, { method: "PATCH", body: { ...form, profile_attributes } }));
    }, "Saved");

  return (
    <div className="max-w-3xl">
      <PageHeader title={`${user.first_name} ${user.last_name}`}>
        <Link href="/admin/users" className="text-sm underline-offset-4 hover:underline">← All users</Link>
      </PageHeader>
      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        <Avatar user={user} size={40} />
        {user.avatar_etag && (
          <Button type="button" variant="ghost" size="sm" onClick={async () => {
            await http(`/admin/users/${user.id}/avatar`, { method: "DELETE" });
            setUser({ ...user, avatar_etag: null });
          }}>Remove picture</Button>
        )}
        <Badge tone={statusTone(user.status)}>{user.status.replace("_", " ")}</Badge>
        {user.mfa_enabled && <Badge tone="good">MFA</Badge>}
        {(user.passkey_count ?? 0) > 0 && <Badge tone="good">{user.passkey_count} passkey{user.passkey_count === 1 ? "" : "s"}</Badge>}
        {user.passkey_required && <Badge tone="info">passkey required</Badge>}
        {user.is_super_admin ? <Badge tone="info">Super admin</Badge> : user.is_admin ? <Badge tone="info">Admin</Badge> : <Badge>User</Badge>}
        <span className="text-muted-foreground">Created {fmt(user.created_at)} · Last login {fmt(user.last_login_at)}</span>
      </div>

      {msg && (
        <Alert variant={msg.ok ? "default" : "destructive"} className="mb-4" role="status">
          <AlertDescription>{msg.text}</AlertDescription>
        </Alert>
      )}
      {issuedCode && (
        <Alert className="mb-4" data-testid="issued-code">
          <AlertDescription>
            Enrolment code: <code className="font-mono text-base font-semibold">{issuedCode}</code>
          </AlertDescription>
        </Alert>
      )}
      {protectedTarget && !isSelf && (
        <Alert className="mb-4">
          <AlertDescription>
            {user.is_super_admin ? "Super administrators cannot be modified by others." : roleReadOnly && !user.is_admin ? "Your administrator role can view users but not change them (no resets, no edits)." : "Only a super administrator can modify administrators."}
          </AlertDescription>
        </Alert>
      )}

      <div role="tablist" aria-label="User sections" className="mb-6 flex gap-1 border-b">
        {([["profile", "Profile"], ["access", "Groups and Roles"], ["applications", "Applications"], ["activity", "Activity"]] as const).map(([k, l]) => (
          <button key={k} role="tab" type="button" aria-selected={tab === k} data-testid={`utab-${k}`} onClick={() => setTab(k)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${tab === k ? "border-primary font-medium" : "border-transparent text-muted-foreground hover:text-foreground"}`}>{l}</button>
        ))}
      </div>
      {tab === "access" && <UserGroupsAndRoles user={user} viewerIsSuperAdmin={!!me.is_super_admin} />}
      {tab === "applications" && <UserApplications userId={user.id} />}
      {tab === "activity" && <UserActivity userId={user.id} />}
      {tab === "profile" && (<>
      <Card className="mb-6">
        <CardHeader><CardTitle>Account</CardTitle></CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="first">First name</Label>
            <Input id="first" value={form.first_name} onChange={(e) => setForm({ ...form, first_name: e.target.value })} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="last">Last name</Label>
            <Input id="last" value={form.last_name} onChange={(e) => setForm({ ...form, last_name: e.target.value })} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="username">Username</Label>
            <Input id="username" value={user.username} readOnly disabled data-testid="username-readonly" />
            <p className="text-xs text-muted-foreground">Fixed when the account was created. Names and email can change without affecting it or the apps this person already has.</p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="email">Email</Label>
            <Input id="email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </div>
        </CardContent>
      </Card>

      <Card className="mb-6">
        <CardHeader><CardTitle>Profile attributes</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            {schema.map((a) => (
              <div key={a.key} className="space-y-2">
                <Label htmlFor={`attr-${a.key}`}>{a.display_name}{a.user_editable ? "" : <span className="ml-1 text-xs text-muted-foreground">(admin only)</span>}</Label>
                <AttrField attr={a} value={attrs[a.key] ?? ""} onChange={(v) => setAttrs({ ...attrs, [a.key]: v })} />
              </div>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">Attributes are defined in the <Link className="underline underline-offset-4" href="/admin/profile-editor">Profile editor</Link>.</p>
        </CardContent>
      </Card>

      <div className="mb-8 flex flex-wrap gap-3">
        <SaveButton dirty={dirty} onClick={save} disabled={protectedTarget && !isSelf}>Save changes</SaveButton>
        {!isSelf && !user.is_super_admin && (
          <Button
            variant="outline"
            disabled={protectedTarget}
            onClick={() =>
              run(async () => apply(await http<User>(`/admin/users/${id}`, { method: "PATCH", body: { status: user.status === "active" ? "deprovisioned" : "active" } })),
                user.status === "active" ? "User deactivated; sessions ended and removed from all groups" : "User activated")
            }
          >
            {user.status === "active" ? "Deactivate" : "Activate"}
          </Button>
        )}
        {!isSelf && !user.is_super_admin && (
          <select
            aria-label="Set account status"
            className="h-10 rounded-md border border-muted-foreground bg-background px-3 text-sm"
            value={user.status}
            disabled={protectedTarget}
            onChange={(e) => {
              const next = e.target.value;
              if (next === "deprovisioned" && !confirm("Deactivate this user? They are signed out everywhere and removed from every group.")) return;
              run(async () => apply(await http<User>(`/admin/users/${id}`, { method: "PATCH", body: { status: next } })), `Status set to ${next.replace("_", " ")}`);
            }}
          >
            {USER_STATUSES.map((s) => <option key={s.value} value={s.value} title={s.hint}>{s.label}</option>)}
          </select>
        )}
        {(user.mfa_enabled || (user.passkey_count ?? 0) > 0 || user.passkey_required) && !isSelf && !protectedTarget && (
          <Button
            variant="outline"
            onClick={() => {
              if (!confirm("Remove this user's authenticator app, passkeys and passkey requirement? They will be signed out everywhere and can sign in with their password again.")) return;
              run(async () => {
                await http(`/admin/users/${id}/mfa/reset`, { method: "POST" });
                apply(await http<User>(`/admin/users/${id}`));
              }, "Sign-in factors reset; the user's sessions were ended");
            }}
          >
            Reset authenticators
          </Button>
        )}
        {me.is_super_admin && user.is_admin && !user.is_super_admin && user.mfa_setup_required && (
          <Button
            variant="outline"
            onClick={() =>
              run(async () => {
                const r = await http<{ code: string; expires_in_hours: number }>(`/admin/users/${id}/enrollment-code`, { method: "POST" });
                setIssuedCode(`${r.code} (single use, valid ${r.expires_in_hours}h)`);
              }, "Enrolment code issued. Give it to the administrator out of band; it is shown only once.")
            }
          >
            Issue enrolment code
          </Button>
        )}
        {me.is_super_admin && !user.is_super_admin && (
          <Button
            variant="outline"
            onClick={() => run(async () => apply(await http<User>(`/admin/users/${id}`, { method: "PATCH", body: { is_admin: !user.is_admin } })), user.is_admin ? "Admin rights removed" : "Admin rights granted")}
          >
            {user.is_admin ? "Remove admin rights" : "Make administrator"}
          </Button>
        )}
      </div>

      {!protectedTarget && (
        <Card className="mb-6">
          <CardHeader><CardTitle>Reset password</CardTitle></CardHeader>
          <CardContent>
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                resetPw();
              }}
            >
            <Label htmlFor="newpw">New password</Label>
            <Input id="newpw" type="password" autoComplete="new-password" value={newPw} onChange={(e) => setNewPw(e.target.value)} />
            <PasswordRules />
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={requireChange} onChange={(e) => setRequireChange(e.target.checked)} />
              Require the user to choose a new password at next sign-in
            </label>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="outline" disabled={!newPw}>
                Reset password
              </Button>
              {(user.status === "staged" || user.status === "provisioned") && (
                <Button type="button" variant="outline" onClick={() => run(() => http(`/admin/users/${id}/send-invite`, { method: "POST" }), "Invitation email sent")}>
                  Send invite
                </Button>
              )}
              {["active", "provisioned", "recovery", "password_expired", "locked_out"].includes(user.status) && (
                <Button type="button" variant="outline" onClick={() => run(() => http(`/admin/users/${id}/send-reset`, { method: "POST" }), "Password reset email sent")}>
                  Email a reset link
                </Button>
              )}
            </div>
            </form>
          </CardContent>
        </Card>
      )}

      {!isSelf && !user.is_super_admin && !protectedTarget && (
        <Card className="border-destructive/50">
          <CardHeader><CardTitle>Danger zone</CardTitle></CardHeader>
          <CardContent>
            <Button
              variant="destructive"
              onClick={async () => {
                if (!confirm(`Permanently delete ${user.email}? This cannot be undone.`)) return;
                try {
                  await http(`/admin/users/${id}`, { method: "DELETE" });
                  router.replace("/admin/users");
                } catch (e) {
                  setMsg({ ok: false, text: e instanceof Error ? e.message : "Failed" });
                }
              }}
            >
              Delete user
            </Button>
          </CardContent>
        </Card>
      )}
      </>)}
    </div>
  );
}
