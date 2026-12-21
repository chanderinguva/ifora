import { fireEvent, render, screen } from "@testing-library/react";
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
    expect(await screen.findByText("queued", { selector: "span" })).toBeVisible();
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
