import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ProvisioningDetail } from "@/components/provisioning-detail";
import { DEFAULT_OPTIONS } from "@/lib/provisioning";

const api = vi.hoisted(() => ({ http: vi.fn() }));
vi.mock("@/lib/http", async (original) => ({ ...await original<typeof import("@/lib/http")>(), http: api.http }));
vi.mock("@/components/auth-guard", () => ({ useCurrentUser: () => ({ is_super_admin: true }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace() {} }) }));

it("keeps unique SCIM source suggestions in first-seen order without changing saved mapping values", async () => {
  const warnings = vi.spyOn(console, "error");
  try {
    const route = "/admin/provisioning-apps/4";
    const fixture = {
      id: 4, name: "Slack SCIM fixture", base_url: "https://fixture.invalid/scim/v2",
      kind: "scim", auth_type: "bearer", enabled: false, options: DEFAULT_OPTIONS,
      mapping: [{ target: "displayName", source: "display_name" }],
      last_test: { ok: null, message: null }, rest_config: null,
    };
    const defaults = [{ target: "displayName", source: "display_name" }];
    const sources = ["email", "display_name", "status", "department", "display_name", "CostCenter", "costcenter", "department"];
    api.http.mockReset().mockImplementation(async (path: string, options?: { method: string; body: { mapping: typeof defaults } }) => {
      if (path === route) return options?.method === "PUT" ? { ...fixture, mapping: options.body.mapping } : fixture;
      if (path === "/admin/provisioning-apps/mapping") return { defaults, sources };
      if (path === "/me/admin-access") return { access: { applications: "write" } };
      return { Resources: [], items: [] };
    });
    const { container } = render(<ProvisioningDetail id="4" embedded />);
    const input = await screen.findByLabelText("Source", { selector: "input" });
    expect(input).toHaveValue("display_name");
    expect(input).toHaveAttribute("list", "prov-sources");
    const values = () => Array.from(container.querySelectorAll<HTMLOptionElement>("#prov-sources option"), (option) => option.value);
    await waitFor(() => expect(values()).toEqual(["email", "display_name", "status", "department", "CostCenter", "costcenter"]));
    expect(screen.getByText("displayName ← display_name")).toBeInTheDocument();
    expect(api.http.mock.calls.filter(([, options]) => options?.method)).toHaveLength(0);

    const template = "{{display_name}} ({{department}})";
    fireEvent.change(input, { target: { value: template } });
    fireEvent.click(await screen.findByRole("button", { name: "Save mapping" }));
    await screen.findByText("Mapping saved");
    expect(api.http).toHaveBeenCalledWith(route, {
      method: "PUT",
      body: expect.objectContaining({ mapping: [{ target: "displayName", source: template }] }),
    });
    expect(api.http.mock.calls.filter(([, options]) => options?.method)).toHaveLength(1);
    expect(warnings.mock.calls.flat().map(String).join("\n")).not.toMatch(/same key|unique.*key/i);
  } finally {
    warnings.mockRestore();
  }
});
