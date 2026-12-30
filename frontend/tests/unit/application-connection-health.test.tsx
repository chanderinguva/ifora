import { act, fireEvent, render, screen, within } from "@testing-library/react";
import styledEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Applications from "@/app/admin/applications/page";
import { connectionSetup, readApplicationRows } from "@/lib/application-connection-health";
import { type AppSummary } from "@/lib/applications";

const api = vi.hoisted(() => ({ http: vi.fn(), push: vi.fn() }));
vi.mock("@/lib/http", async (importOriginal) => ({ ...await importOriginal<typeof import("@/lib/http")>(), http: api.http }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: api.push }) }));
beforeEach(() => { api.http.mockReset(); api.push.mockReset(); });

const app = (extra: Partial<AppSummary> = {}) => ({
  id: 1, name: "Synthetic app", sign_on_mode: "none", status: "active", visible: true, require_assignment: true,
  launch_url: null, oidc_client: null, saml: null, swa: null, provisioning: null,
  assigned_users: 1, assigned_groups: 0, has_icon: false, ...extra,
}) as AppSummary;
const client = { id: 20, client_id: "RAW_CLIENT_ID", name: "RAW_CLIENT_NAME", client_type: "public" };
const saml = { sp_entity_id: "RAW_SP_ID", acs_url: "https://example.invalid/RAW_ACS" };
const swa = { login_url: "https://example.invalid/RAW_SWA" };
const bookmark = "https://example.invalid/RAW_BOOKMARK";
const invalid = (extra: Record<string, unknown>) => ({ ...app(), ...extra }) as AppSummary;

describe("configuration evidence", () => {
  it.each([
    [app({ sign_on_mode: "oidc" }), "missing", "Client not linked", "needs-setup"],
    [app({ sign_on_mode: "oidc", oidc_client: client }), "configured", "Client linked", "configured"],
    [app({ sign_on_mode: "oidc", oidc_client: { ...client, client_type: "service" } }), "configured", "Client linked (machine-to-machine)", "configured"],
    [app({ sign_on_mode: "saml" }), "missing", "Provider missing", "needs-setup"],
    [app({ sign_on_mode: "saml", saml }), "configured", "Provider present", "configured"],
    [app({ sign_on_mode: "swa" }), "missing", "Configuration missing", "needs-setup"],
    [app({ sign_on_mode: "swa", swa }), "configured", "Configuration present", "configured"],
    [app({ sign_on_mode: "bookmark" }), "missing", "Launch URL missing", "needs-setup"],
    [app({ sign_on_mode: "bookmark", launch_url: bookmark }), "configured", "Launch URL present (not SSO)", "configured"],
    [app(), "na", "Not applicable", "inactive-na"],
  ])("projects only saved facts for %o", (row, state, detail, category) => {
    const result = connectionSetup(row);
    expect(result.signOn.state).toBe(state);
    expect(result.signOn.detail).toBe(detail);
    expect(result.category).toBe(category);
    expect(JSON.stringify(result)).not.toContain("RAW_");
  });

  it("flags exactly zero required assignment records only for active applications", () => {
    const values = { sign_on_mode: "oidc" as const, oidc_client: client, assigned_users: 0, assigned_groups: 0 };
    expect(connectionSetup(app(values))).toMatchObject({ noAssignmentRecords: true, category: "needs-setup" });
    expect(connectionSetup(app({ ...values, status: "inactive" }))).toMatchObject({ noAssignmentRecords: false, category: "inactive-na" });
    expect(connectionSetup(app({ ...values, visible: false, require_assignment: false }))).toMatchObject({ noAssignmentRecords: false, category: "configured", visible: false });
    expect(connectionSetup(app({ ...values, assigned_groups: 1 }))).toMatchObject({ noAssignmentRecords: false, category: "configured" });
    expect(connectionSetup(app({ assigned_users: 0, assigned_groups: 0 })).category).toBe("needs-setup");
  });

  it("keeps provisioning on, off, absent and unknown independent of sign-on and lifecycle", () => {
    expect(connectionSetup(app({ sign_on_mode: "saml", saml, provisioning: { id: 3, kind: "rest", enabled: false } })).provisioning).toEqual({ label: "REST (off)", state: "off" });
    expect(connectionSetup(app({ provisioning: { id: 3, kind: "scim", enabled: true } })).provisioning).toEqual({ label: "SCIM (on)", state: "on" });
    expect(connectionSetup(app()).provisioning.state).toBe("absent");
    expect(connectionSetup(invalid({ provisioning: { id: 3, kind: "RAW_KIND", enabled: true } })).provisioning).toEqual({ label: "Unknown setting", state: "unknown" });
    expect(connectionSetup(invalid({ provisioning: { id: 3, kind: "scim", enabled: "false" } })).provisioning.state).toBe("unknown");
  });

  it.each([
    { sign_on_mode: "RAW_UNKNOWN" },
    { sign_on_mode: "oidc", oidc_client: undefined },
    { sign_on_mode: "oidc", oidc_client: { ...client, client_type: "RAW_TYPE" } },
    { sign_on_mode: "oidc", oidc_client: { id: 0 } },
    { sign_on_mode: "saml", saml: {} },
    { sign_on_mode: "swa", swa: { login_url: 7 } },
    { sign_on_mode: "bookmark", launch_url: undefined },
    { sign_on_mode: "bookmark", launch_url: 5 },
  ])("marks malformed or unavailable sign-on facts unknown", (extra) => {
    const result = connectionSetup(invalid(extra));
    expect(result.signOn.state).toBe("unknown");
    expect(result.category).toBe("unknown");
    expect(JSON.stringify(result)).not.toContain("RAW_");
  });

  it("does not treat missing, negative, fractional or boolean counts as zero", () => {
    for (const bad of [-1, 0.5, true, "0", undefined, null, NaN, Infinity]) {
      const result = connectionSetup(invalid({ sign_on_mode: "oidc", oidc_client: client, assigned_users: bad, assigned_groups: 0 }));
      expect(result).toMatchObject({ userRecords: null, noAssignmentRecords: false, category: "unknown" });
    }
    const result = connectionSetup(invalid({ status: undefined, require_assignment: undefined, visible: "false" }));
    expect(result).toMatchObject({ active: null, visible: null, assignmentRequired: null, category: "unknown" });
  });

  it("requires a valid returned row identity and does not silently drop invalid or duplicate rows", () => {
    expect(readApplicationRows({ items: [app(), app({ id: 2, name: "Second" })] })).toHaveLength(2);
    expect(readApplicationRows({ items: [] })).toEqual([]);
    expect(readApplicationRows({ items: [app({ name: " " }), app({ id: 2 })] })).toHaveLength(2);
    for (const malformed of [null, {}, { items: {} }, { items: [null] }, { items: [app(), app()] }, { items: [app({ id: 0 })] }, { items: [invalid({ name: 99 })] }]) {
      expect(readApplicationRows(malformed)).toBeNull();
    }
  });
});

describe("Applications setup results", () => {
  const rows = [
    app({ id: 1, name: "Cedar", sign_on_mode: "saml", has_icon: true }),
    app({ id: 2, name: "Atlas", sign_on_mode: "oidc", oidc_client: client, provisioning: { id: 6, kind: "scim", enabled: true } }),
    app({ id: 3, name: "Ember", sign_on_mode: "oidc", oidc_client: { ...client, client_type: "service" }, require_assignment: false, assigned_users: 0, visible: false }),
    app({ id: 4, name: "Delta", sign_on_mode: "saml", saml, assigned_groups: 0, assigned_users: 0 }),
    app({ id: 5, name: "Juniper", sign_on_mode: "swa", swa, status: "inactive" }),
    app({ id: 6, name: "Lumen", sign_on_mode: "none" }),
    app({ id: 7, name: "Sage", assigned_users: -1 }),
  ];
  const filter = (label: string) => screen.getByRole("button", { name: new RegExp(label) });
  const table = () => within(screen.getByTestId("apps-table"));
  const names = () => table().getAllByRole("link").map((link) => link.getAttribute("href"));

  it("shows returned counts, preserves list order, exact links and create route, and filters locally with no new icon or list reads", async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: false });
    vi.stubGlobal("fetch", fetch);
    api.http.mockResolvedValue({ items: rows });
    try {
      render(<Applications />);
      await screen.findByRole("link", { name: /Cedar$/ });
      expect(screen.getByText("Configuration evidence, not a live connection test.", { exact: false })).toBeInTheDocument();
      expect(filter("All results")).toHaveTextContent("7");
      expect(filter("Needs setup")).toHaveTextContent("2");
      expect(filter("Configured evidence")).toHaveTextContent("2");
      expect(filter("Inactive or N/A")).toHaveTextContent("2");
      expect(filter("Unknown")).toHaveTextContent("1");
      const initialNames = names();
      expect(initialNames).toEqual([1, 2, 3, 4, 5, 6, 7].map((id) => `/admin/applications/${id}`));
      expect(screen.getByRole("link", { name: /Cedar$/ })).toHaveAttribute("href", "/admin/applications/1");
      expect(screen.getByRole("link", { name: /Cedar$/ }).getAttribute("href")).not.toContain("#");
      expect(screen.getByText("No assignment records")).toBeInTheDocument();
      expect(screen.getByText("Client linked (machine-to-machine)")).toBeInTheDocument();
      expect(screen.getByText("SCIM (on)")).toBeInTheDocument();
      expect(screen.getByText("User records unknown")).toBeInTheDocument();
      expect(document.body.innerHTML).not.toContain("RAW_");
      const u = styledEvent.setup();
      filter("Needs setup").focus();
      await u.keyboard("{Enter}");
      expect(filter("Needs setup")).toHaveAttribute("aria-pressed", "true");
      expect(table().getByRole("link", { name: /Cedar$/ })).toBeVisible();
      expect(table().getByRole("link", { name: /Delta$/ })).toBeVisible();
      expect(table().queryByRole("link", { name: /Atlas$/ })).toBeNull();
      await u.click(filter("Configured evidence"));
      expect(table().getByRole("link", { name: /Atlas$/ })).toBeVisible();
      expect(table().queryByRole("link", { name: /Cedar$/ })).toBeNull();
      await u.click(filter("All results"));
      expect(names()).toEqual(initialNames);
      expect(api.http.mock.calls).toEqual([["/admin/applications"]]);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("region", { name: "Application connection setup results" })).toHaveAttribute("tabindex", "0");
      fireEvent.click(screen.getByRole("button", { name: "Create app integration" }));
      expect(api.push).toHaveBeenCalledWith("/admin/applications/new");
    } finally { vi.unstubAllGlobals(); }
  });

  it("preserves server search and shows no matching local filter separately from empty search", async () => {
    api.http.mockResolvedValueOnce({ items: rows }).mockResolvedValueOnce({ items: [rows[0]] }).mockResolvedValueOnce({ items: [] });
    // No real icon fetch: this instance uses the same records with synthetic icon mock.
    const iconFetch = vi.fn().mockResolvedValue({ ok: false });
    vi.stubGlobal("fetch", iconFetch);
    try {
      render(<Applications />);
      await screen.findByRole("link", { name: /Cedar$/ });
      fireEvent.change(screen.getByRole("textbox", { name: "Search applications" }), { target: { value: "Cedar" } });
      await screen.findByText(/Showing 1 of 1 returned applications/);
      expect(api.http).toHaveBeenLastCalledWith("/admin/applications?q=Cedar");
      expect(iconFetch).toHaveBeenCalledTimes(1);
      fireEvent.click(filter("Configured evidence"));
      expect(screen.getByText("No applications match this setup filter.")).toBeInTheDocument();
      expect(api.http).toHaveBeenCalledTimes(2);
      fireEvent.change(screen.getByRole("textbox", { name: "Search applications" }), { target: { value: "Nonexistent" } });
      expect(await screen.findByText("No applications match this search.")).toBeInTheDocument();
    } finally { vi.unstubAllGlobals(); }
  });

  it("never presents a stale success or raw error after newer searches, and distinguishes unavailable data from zero", async () => {
    let lateResolve!: (v: unknown) => void;
    let lateReject!: (e: Error) => void;
    api.http.mockResolvedValueOnce({ items: [app({ name: "Initial row" })] })
      .mockImplementationOnce(() => new Promise((resolve) => { lateResolve = resolve; }))
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { lateReject = reject; }))
      .mockResolvedValueOnce({ items: [app({ name: "Latest row" })] })
      .mockRejectedValueOnce(new Error("RAW_UNSAFE_ERROR"));
    render(<Applications />);
    await screen.findByRole("link", { name: /Initial row$/ });
    const input = screen.getByRole("textbox", { name: "Search applications" });
    fireEvent.change(input, { target: { value: "late a" } });
    expect(screen.getByText("Loading applications…")).toBeInTheDocument();
    expect(filter("All results")).toHaveTextContent("—");
    expect(table().queryByRole("link", { name: /Initial row$/ })).toBeNull();
    fireEvent.change(input, { target: { value: "late b" } });
    fireEvent.change(input, { target: { value: "latest" } });
    await screen.findByRole("link", { name: /Latest row$/ });
    await act(async () => { lateResolve({ items: [app({ name: "Stale row" })] }); lateReject(new Error("RAW_STALE_ERROR")); });
    expect(table().queryByRole("link", { name: /Stale row$/ })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.change(input, { target: { value: "failure" } });
    expect(await screen.findByText("Could not load application setup. No current results are available.")).toBeInTheDocument();
    expect(table().queryByRole("link", { name: /Latest row$/ })).toBeNull();
    expect(filter("All results")).toHaveTextContent("—");
    expect(document.body.innerHTML).not.toContain("RAW_");
  });

  it("does not revive the old snapshot when a query changes away and back", async () => {
    let firstLater!: (v: unknown) => void;
    let secondLater!: (v: unknown) => void;
    api.http.mockResolvedValueOnce({ items: [app({ name: "Initial result" })] })
      .mockImplementationOnce(() => new Promise((resolve) => { firstLater = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { secondLater = resolve; }));
    render(<Applications />);
    await screen.findByRole("link", { name: /Initial result$/ });
    const input = screen.getByRole("textbox", { name: "Search applications" });
    fireEvent.change(input, { target: { value: "Other" } });
    fireEvent.change(input, { target: { value: "" } });
    expect(filter("All results")).toHaveTextContent("—");
    expect(screen.getByText("Loading applications…")).toBeInTheDocument();
    expect(table().queryByRole("link", { name: /Initial result$/ })).toBeNull();
    await act(async () => firstLater({ items: [app({ name: "Other result" })] }));
    expect(table().queryByRole("link", { name: /Other result$/ })).toBeNull();
    await act(async () => secondLater({ items: [app({ name: "Refreshed result" })] }));
    expect(table().getByRole("link", { name: /Refreshed result$/ })).toBeVisible();
  });

  it("keeps a whitespace-only saved app visible and accessible beside other rows", async () => {
    api.http.mockResolvedValue({ items: [app({ name: " " }), app({ id: 2, name: "Named application" })] });
    render(<Applications />);
    expect(await screen.findByRole("link", { name: "Unnamed application (#1)" })).toHaveAttribute("href", "/admin/applications/1");
    expect(screen.getByRole("link", { name: "Named application" })).toHaveAttribute("href", "/admin/applications/2");
    expect(filter("All results")).toHaveTextContent("2");
  });

  it("distinguishes an empty application list from a malformed response", async () => {
    api.http.mockResolvedValueOnce({ items: [] }).mockResolvedValueOnce({ items: null });
    render(<Applications />);
    expect(await screen.findByText("No applications yet.")).toBeInTheDocument();
    expect(filter("All results")).toHaveTextContent("0");
    fireEvent.change(screen.getByRole("textbox", { name: "Search applications" }), { target: { value: "Malformed" } });
    expect(await screen.findByText("Could not load application setup. No current results are available.")).toBeInTheDocument();
    expect(filter("All results")).toHaveTextContent("—");
  });
});
