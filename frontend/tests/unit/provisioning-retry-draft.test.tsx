import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ProvisioningDetail } from "@/components/provisioning-detail";
import { DEFAULT_OPTIONS } from "@/lib/provisioning";
import { ApiError } from "@/lib/http";

const api = vi.hoisted(() => ({ http: vi.fn() }));
vi.mock("@/lib/http", async (original) => ({ ...await original<typeof import("@/lib/http")>(), http: api.http }));
vi.mock("@/components/auth-guard", () => ({ useCurrentUser: () => ({ is_super_admin: true }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace() {} }) }));

it.each([true, false])("keeps unsaved connection and mapping drafts through a manual retry (accepted=%s)", async (accepted) => {
  const route = "/admin/provisioning-apps/4";
  const retry = `${route}/tasks/8/retry`;
  const assignment = `${route}/assignments`;
  const tasks = `${route}/tasks`;
  const links = `${route}/links?count=50`;
  const app = {
    id: 4, name: "Synthetic SCIM app", base_url: "https://original.invalid/scim/v2",
    kind: "scim", auth_type: "bearer", enabled: false, options: DEFAULT_OPTIONS,
    mapping: [{ target: "displayName", source: "display_name" }],
    last_test: { ok: null, message: null }, rest_config: null,
    queued: 0, failed_tasks: 1, provisioned: 0,
  };
  let queued = false;
  api.http.mockReset().mockImplementation(async (path: string, args?: { method: string }) => {
    if (path === route) return app;
    if (path === retry && args?.method === "POST") {
      if (!accepted) throw new ApiError(409, "Only failed tasks can be retried");
      queued = true;
      return { success: true };
    }
    if (path === tasks) return { items: [{ id: 8, resource_type: "user", user_id: 11, op: "sync", attempts: queued ? 0 : 6,
      status: queued ? "queued" : "failed", last_error: null, created_at: "2026-01-01T00:00:00Z" }] };
    if (path === "/me/admin-access") return { access: { applications: "write" } };
    if (path === "/admin/provisioning-apps/mapping") return { defaults: [], sources: ["display_name"] };
    return { Resources: [], items: [] };
  });
  render(<ProvisioningDetail id="4" embedded />);
  const button = await screen.findByRole("button", { name: "Retry" });
  const connection = screen.getByDisplayValue(app.base_url);
  const source = screen.getByLabelText("Source", { selector: "input" });
  fireEvent.change(connection, { target: { value: "https://draft.invalid/scim/v2" } });
  fireEvent.change(source, { target: { value: "{{display_name}}" } });
  expect(screen.getByRole("button", { name: "Save" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Save mapping" })).toBeVisible();
  fireEvent.click(button);

  if (accepted) {
    expect(await screen.findByText("Queued", { selector: "span" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  } else {
    expect(await screen.findByText("Only failed tasks can be retried")).toBeVisible();
    expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
  }
  expect(connection).toHaveValue("https://draft.invalid/scim/v2");
  expect(source).toHaveValue("{{display_name}}");
  if (accepted) expect(screen.getByText("Retry queued. Follow its progress in Activity; the summary above is a snapshot.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Save" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Save mapping" })).toBeVisible();
  expect(api.http.mock.calls.filter(([, options]) => options?.method)).toEqual([[retry, { method: "POST" }]]);
  expect(api.http.mock.calls.filter(([path]) => path === route)).toHaveLength(1);
  expect(api.http.mock.calls.filter(([path]) => path === assignment)).toHaveLength(1);
  expect(api.http.mock.calls.filter(([path]) => path === tasks)).toHaveLength(accepted ? 2 : 1);
  expect(api.http.mock.calls.filter(([path]) => path === links)).toHaveLength(accepted ? 2 : 1);
});


it("labels known task states and positive recorded attempts without reinterpreting an unknown status", async () => {
  const app = {
    id: 4, name: "Synthetic SCIM app", base_url: "https://fixture.invalid/scim/v2",
    kind: "scim", auth_type: "bearer", enabled: false, options: DEFAULT_OPTIONS,
    mapping: [], last_test: { ok: null, message: null }, rest_config: null,
    queued: 2, failed_tasks: 1, provisioned: 1,
  };
  const tasks = [
    ["queued", 0, null, null], ["running", 1, null, null],
    ["succeeded", 2, "fixture result", null], ["failed", 1, null, "fixture error"],
    ["future_state", 0, null, null],
  ] as const;
  api.http.mockReset().mockImplementation(async (path: string) => {
    if (path === "/admin/provisioning-apps/4") return app;
    if (path.endsWith("/tasks")) return { items: tasks.map(([status, attempts, result, last_error], index) => ({
      id: index + 1, user_id: index + 11, resource_type: "user", op: "sync", status, attempts, result, last_error,
      created_at: "2026-01-01T00:00:00Z",
    })) };
    if (path === "/me/admin-access") return { access: { applications: "write" } };
    if (path === "/admin/provisioning-apps/mapping") return { defaults: [], sources: [] };
    return { Resources: [], items: [] };
  });
  render(<ProvisioningDetail id="4" embedded />);
  const table = within(await screen.findByTestId("tasks"));
  const row = (label: string) => within(table.getByText(label).closest("tr")!);
  expect(row("Queued").queryByText(/recorded attempt/)).not.toBeInTheDocument();
  expect(row("Running").getByText("1 recorded attempt")).toBeVisible();
  expect(row("Succeeded").getByText("2 recorded attempts")).toBeVisible();
  expect(row("Succeeded").getByText("fixture result")).toBeVisible();
  expect(row("Failed").getByText("1 recorded attempt")).toBeVisible();
  expect(row("Failed").getByText("fixture error")).toBeVisible();
  expect(row("Failed").getByRole("button", { name: "Retry" })).toBeVisible();
  expect(row("future_state").queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  expect(table.getAllByRole("button", { name: "Retry" })).toHaveLength(1);
  expect(api.http.mock.calls.filter(([, options]) => options?.method)).toHaveLength(0);
});
