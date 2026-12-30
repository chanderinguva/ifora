import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProvisioningDetail } from "@/components/provisioning-detail";
import { DEFAULT_OPTIONS, toBody, type ProvApp } from "@/lib/provisioning";

const fixture = vi.hoisted(() => ({
  http: vi.fn(),
  superAdmin: true,
  earlyEdit: false,
  editedInputs: [] as string[],
}));
vi.mock("@/lib/http", async (original) => ({ ...await original<typeof import("@/lib/http")>(), http: fixture.http }));
vi.mock("@/components/auth-guard", () => ({ useCurrentUser: () => ({ is_super_admin: fixture.superAdmin }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {} }) }));

// A test-only early-edit seam: use the real Input and native input events during the first
// ready commit, before a passive-effect baseline has had a chance to commit. No app handlers
// or dirty logic are mocked. Other cases use the same Input without injecting events.
vi.mock("@/components/ui/input", async (original) => {
  const { Input } = await original<typeof import("@/components/ui/input")>();
  const React = await import("react");
  return {
    Input: function EarlyInput(props: import("@/components/ui/input").InputProps) {
      const ref = React.useRef<HTMLInputElement>(null);
      React.useLayoutEffect(() => {
        const input = ref.current;
        if (!fixture.earlyEdit || !input || input.disabled) return;
        const value = props.id === "d-url" ? "https://draft.invalid/scim/v2" :
          props["aria-label"] === "Source" ? "{{display_name}}" : null;
        if (value === null) return;
        fixture.editedInputs.push(value);
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
        input.dispatchEvent(new window.Event("input", { bubbles: true }));
      }, []);
      return <Input {...props} ref={ref} />;
    },
  };
});

const route = "/admin/provisioning-apps/4";
const tasks = route + "/tasks";
const links = route + "/links?count=50";
const assignments = route + "/assignments";
const retry = tasks + "/8/retry";
const originalUrl = "https://original.invalid/scim/v2";
const draftUrl = "https://draft.invalid/scim/v2";
const mapping = [{ target: "displayName", source: "display_name" }];
const draftMapping = [{ target: "displayName", source: "{{display_name}}" }];

function makeApp(over: Partial<ProvApp> = {}): ProvApp {
  return {
    id: 4, public_id: "fixture", application_id: 3, name: "Synthetic app",
    description: null, kind: "scim", base_url: originalUrl, auth_type: "bearer",
    header_name: null, token_url: null, client_id: null, scope: null,
    enabled: true, created_by: null, options: { ...DEFAULT_OPTIONS }, mapping,
    rest_config: null, last_test: { at: null, ok: null, message: null },
    assigned_users: 0, assigned_groups: 0, provisioned: 0, errors: 0, queued: 0, failed_tasks: 1,
    ...over,
  };
}

function mockApp(app = makeApp(), over: { rejectSave?: boolean; rejectRetry?: boolean; normalized?: ProvApp } = {}) {
  let stored = app;
  let queued = false;
  fixture.http.mockReset().mockImplementation(async (path: string, args?: { method: string, body?: Record<string, unknown> }) => {
    if (path === route && args?.method === "PUT") {
      if (over.rejectSave) throw new Error("Synthetic save rejected");
      if (!over.normalized) throw new Error("Unexpected PUT");
      stored = over.normalized;
      return stored;
    }
    if (path === route && !args?.method) return stored;
    if (path === retry && args?.method === "POST") {
      if (over.rejectRetry) throw new Error("Synthetic retry rejected");
      queued = true;
      return { success: true };
    }
    if (path === tasks && !args?.method) return { items: [{
      id: 8, resource_type: "user", user_id: 11, group_id: null, op: "sync",
      attempts: queued ? 0 : 6, status: queued ? "queued" : "failed",
      result: null, last_error: null, created_at: "2026-01-01T00:00:00Z",
    }] };
    if (path === "/me/admin-access") return { access: { applications: fixture.superAdmin ? "write" : "read" } };
    if (path === "/admin/provisioning-apps/mapping") return { defaults: [], sources: ["display_name"] };
    if (path === links && !args?.method) return { Resources: [] };
    if (path === assignments && !args?.method) return { items: [] };
    if (path.startsWith("/admin/users?") || path.startsWith("/admin/groups?")) return { Resources: [] };
    throw new Error("Unexpected synthetic request: " + path);
  });
}

const writes = () => fixture.http.mock.calls.filter(([, options]) => options?.method);
const reads = (path: string) => fixture.http.mock.calls.filter(([p, options]) => p === path && !options?.method);
const save = () => screen.queryByRole("button", { name: /^Save$/ });
const saveMapping = () => screen.queryByRole("button", { name: /^Save mapping$/ });
const connection = () => screen.getByLabelText("Base URL");
const source = () => screen.getByLabelText("Source", { selector: "input" });
const secret = () => screen.getByLabelText(/New credential/);
const change = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } });

beforeEach(() => {
  fixture.superAdmin = true;
  fixture.earlyEdit = false;
  fixture.editedInputs = [];
});

afterEach(() => {
  vi.useRealTimers();
});

it("recognizes edits during the first ready commit and clears only when reverted to server values", async () => {
  fixture.earlyEdit = true;
  mockApp();
  render(<ProvisioningDetail id="4" embedded />);
  await screen.findByLabelText("Base URL");
  await act(async () => {}); // Flush any already-queued React updates without a timing sleep.
  expect(fixture.editedInputs).toHaveLength(2);
  expect(fixture.editedInputs).toEqual(expect.arrayContaining(["{{display_name}}", draftUrl]));
  expect(connection()).toHaveValue(draftUrl);
  expect(source()).toHaveValue("{{display_name}}");
  expect(save()).toBeVisible();
  expect(saveMapping()).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("Queued", { selector: "span" })).toBeVisible();
  expect(save()).toBeVisible();
  expect(saveMapping()).toBeVisible();
  change(connection(), originalUrl);
  expect(save()).not.toBeInTheDocument();
  expect(saveMapping()).toBeVisible();
  change(source(), "display_name");
  expect(saveMapping()).not.toBeInTheDocument();
  expect(writes()).toEqual([[retry, { method: "POST" }]]);
  expect(reads(route)).toHaveLength(1);
  expect(reads(assignments)).toHaveLength(1);
  expect(reads(tasks)).toHaveLength(2);
  expect(reads(links)).toHaveLength(2);
});

it("compares connection fields, options and mapping independently; a draft opens the existing Push Groups warning", async () => {
  mockApp();
  const prompt = vi.spyOn(window, "confirm").mockReturnValue(false);
  render(<ProvisioningDetail id="4" embedded />);
  await screen.findByLabelText("Base URL");
  expect(save()).not.toBeInTheDocument();
  expect(saveMapping()).not.toBeInTheDocument();
  const updates = screen.getByRole("checkbox", { name: "Push profile updates" });
  fireEvent.click(updates);
  expect(save()).toBeVisible();
  expect(saveMapping()).not.toBeInTheDocument();
  fireEvent.click(updates);
  expect(save()).not.toBeInTheDocument();
  change(source(), "{{display_name}}");
  expect(save()).not.toBeInTheDocument();
  expect(saveMapping()).toBeVisible();
  fireEvent.click(screen.getByRole("tab", { name: "Push Groups" }));
  expect(prompt).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("tab", { name: "Settings and mappings" })).toHaveAttribute("aria-selected", "true");
  expect(source()).toHaveValue("{{display_name}}");
  change(source(), "display_name");
  expect(saveMapping()).not.toBeInTheDocument();
  expect(writes()).toEqual([]);
});

it.each([false, true])("preserves both drafts through background refresh and a retry (rejected=%s)", async (rejectRetry) => {
  mockApp(makeApp(), { rejectRetry });
  render(<ProvisioningDetail id="4" embedded />);
  const retryButton = await screen.findByRole("button", { name: "Retry" });
  change(connection(), draftUrl);
  change(source(), "{{display_name}}");
  expect(save()).toBeVisible();
  expect(saveMapping()).toBeVisible();
  fireEvent.click(retryButton);
  if (rejectRetry) {
    expect(await screen.findByText("Synthetic retry rejected")).toBeVisible();
  } else {
    expect(await screen.findByText("Queued", { selector: "span" })).toBeVisible();
  }
  expect(connection()).toHaveValue(draftUrl);
  expect(source()).toHaveValue("{{display_name}}");
  expect(save()).toBeVisible();
  expect(saveMapping()).toBeVisible();
  expect(writes()).toEqual([[retry, { method: "POST" }]]);
  expect(reads(route)).toHaveLength(1);
  expect(reads(assignments)).toHaveLength(1);
  expect(reads(tasks)).toHaveLength(rejectRetry ? 1 : 2);
  expect(reads(links)).toHaveLength(rejectRetry ? 1 : 2);
});

it("polls only work lists and never accepts unsaved drafts as a baseline", async () => {
  vi.useFakeTimers();
  mockApp();
  render(<ProvisioningDetail id="4" embedded />);
  await act(async () => {});
  change(connection(), draftUrl);
  change(source(), "{{display_name}}");
  expect(save()).toBeVisible();
  expect(saveMapping()).toBeVisible();
  await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
  expect(reads(tasks)).toHaveLength(2);
  expect(reads(links)).toHaveLength(2);
  expect(reads(route)).toHaveLength(1);
  expect(reads(assignments)).toHaveLength(1);
  expect(connection()).toHaveValue(draftUrl);
  expect(source()).toHaveValue("{{display_name}}");
  expect(save()).toBeVisible();
  expect(saveMapping()).toBeVisible();
  expect(writes()).toEqual([]);
});

it.each(["Save", "Save mapping"])("uses the normalized accepted response and clears both drafts with %s", async (buttonName) => {
  const app = makeApp();
  const normalized = makeApp({ base_url: "https://normalized.invalid/scim/v2", mapping: [{ target: "displayName", source: "normalized_source" }] });
  mockApp(app, { normalized });
  render(<ProvisioningDetail id="4" embedded />);
  await screen.findByLabelText("Base URL");
  expect(secret()).toHaveValue("");
  change(connection(), draftUrl);
  change(source(), "{{display_name}}");
  change(secret(), "synthetic-fixture-only");
  fireEvent.click(screen.getByRole("button", { name: new RegExp("^" + buttonName + "$") }));
  await waitFor(() => expect(connection()).toHaveValue(normalized.base_url));
  expect(source()).toHaveValue("normalized_source");
  expect(secret()).toHaveValue("");
  expect(save()).not.toBeInTheDocument();
  expect(saveMapping()).not.toBeInTheDocument();
  expect(writes()).toEqual([[route, { method: "PUT", body: {
    ...toBody(app), base_url: draftUrl, mapping: draftMapping, secret: "synthetic-fixture-only",
  } }]]);
  expect(reads(route)).toHaveLength(2);
  expect(reads(assignments)).toHaveLength(2);
  expect(reads(tasks)).toHaveLength(2);
  expect(reads(links)).toHaveLength(2);
});

it("keeps both dirty controls and drafts after a rejected save", async () => {
  const app = makeApp();
  mockApp(app, { rejectSave: true });
  render(<ProvisioningDetail id="4" embedded />);
  await screen.findByLabelText("Base URL");
  change(connection(), draftUrl);
  change(source(), "{{display_name}}");
  fireEvent.click(save()!);
  expect(await screen.findByText("Synthetic save rejected")).toBeVisible();
  expect(connection()).toHaveValue(draftUrl);
  expect(source()).toHaveValue("{{display_name}}");
  expect(save()).toBeVisible();
  expect(saveMapping()).toBeVisible();
  expect(writes()).toEqual([[route, { method: "PUT", body: {
    ...toBody(app), base_url: draftUrl, mapping: draftMapping,
  } }]]);
  expect(reads(route)).toHaveLength(1);
  expect(reads(assignments)).toHaveLength(1);
  expect(reads(tasks)).toHaveLength(1);
  expect(reads(links)).toHaveLength(1);
});

it("uses the same pretty-printed REST configuration as the accepted app baseline", async () => {
  const config = { create: { method: "POST", path: "/users" } };
  const app = makeApp({ kind: "rest", rest_config: config });
  mockApp(app);
  render(<ProvisioningDetail id="4" embedded />);
  const operations = await screen.findByLabelText("Gateway operations (JSON)");
  const pretty = JSON.stringify(config, null, 2);
  expect(operations).toHaveValue(pretty);
  expect(save()).not.toBeInTheDocument();
  change(operations, JSON.stringify(config));
  expect(save()).toBeVisible();
  expect(saveMapping()).not.toBeInTheDocument();
  change(operations, pretty);
  expect(save()).not.toBeInTheDocument();
  expect(writes()).toEqual([]);
});

it("keeps connection and mapping read-only for the existing read-only role", async () => {
  fixture.superAdmin = false;
  mockApp();
  render(<ProvisioningDetail id="4" embedded />);
  await screen.findByLabelText("Base URL");
  expect(connection()).toBeDisabled();
  expect(source()).toBeDisabled();
  expect(secret()).toBeDisabled();
  expect(screen.getByRole("checkbox", { name: "Push profile updates" })).toBeDisabled();
  expect(save()).not.toBeInTheDocument();
  expect(saveMapping()).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  expect(writes()).toEqual([]);
});
