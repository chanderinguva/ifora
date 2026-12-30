import { StrictMode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import ProvisioningApps from "@/app/admin/app-provisioning/page";
import { connectionEvidence, matchesEvidence, recordedCount, recordedTest } from "@/lib/provisioning-evidence";
import { http } from "@/lib/http";

vi.mock("@/lib/http", () => ({ http: vi.fn() }));
const mockHttp = vi.mocked(http);
const baseline = {
  id: 1, name: "Atlas", kind: "scim", base_url: "https://baseline.example.test",
  enabled: true, last_test: { at: "2026-12-20T12:30:45.123456+00:00", ok: true, message: "PRIVATE_DIAGNOSTIC" },
  provisioned: 4, assigned_users: 3, assigned_groups: 1, queued: 3, failed_tasks: 0, errors: 0,
};
const fixtures = [
  baseline,
  { ...baseline, id: 2, name: "Beacon", enabled: false, last_test: { at: "2026-12-21T08:20:10-05:00", ok: false, message: "PRIVATE_DIAGNOSTIC" } },
  { ...baseline, id: 3, name: "Cedar", errors: 2, failed_tasks: 1 },
  { ...baseline, id: 4, name: "Delta", enabled: false, last_test: { at: null, ok: null } },
  { ...baseline, id: 5, name: "Evergreen", enabled: "false", queued: "0", failed_tasks: -1, errors: null, last_test: { at: "2026-02-30T09:30:00Z", ok: true } },
];

function route(items: unknown = fixtures, access = "read") {
  mockHttp.mockImplementation(async (path) => {
    if (path === "/me/admin-access") return { access: { applications: access } };
    if (path === "/admin/provisioning-apps") return { items };
    if (path === "/admin/provisioning-apps/presets") return { items: [], available: true };
    throw new Error("Unexpected request");
  });
}
beforeEach(() => { mockHttp.mockReset(); });

describe("provisioning evidence predicates", () => {
  it("preserves fractional precision while converting offset to exact UTC", () => {
    expect(recordedTest({ ok: true, at: "2024-03-01T00:15:00.123456+01:00" })).toEqual({
      state: "passed", timestamp: { iso: "2024-02-29T23:15:00.123456Z", label: "2024-02-29 23:15:00.123456 UTC" },
    });
    expect(recordedTest({ ok: false, at: "2026-12-21T08:20:10-05:00" })).toEqual({
      state: "failed", timestamp: { iso: "2026-12-21T13:20:10Z", label: "2026-12-21 13:20:10 UTC" },
    });
  });
  it.each(["2026-02-30T00:00:00Z", "2025-02-29T00:00:00Z", "2026-04-31T00:00:00Z", "2026-01-01T24:00:00Z",
    "2026-01-01T00:60:00Z", "2026-01-01T00:00:60Z", "2026-01-01T00:00:00", "2026-01-01T00:00:00+24:00",
    "2026-01-01T00:00:00+01:60", "2026-01-01T00:00:00Z trailing", "", "yesterday", 123, null])("treats invalid timestamp %j as unknown", (at) => {
      expect(recordedTest({ ok: true, at })).toEqual({ state: "unknown" });
  });
  it("distinguishes reset from inconsistent or malformed result", () => {
    expect(recordedTest({ ok: null, at: null })).toEqual({ state: "not-tested" });
    expect(recordedTest({ ok: null, at: baseline.last_test.at })).toEqual({ state: "unknown" });
    expect(recordedTest({ ok: "false", at: baseline.last_test.at })).toEqual({ state: "unknown" });
    expect(recordedTest({})).toEqual({ state: "unknown" });
    expect(recordedTest(null)).toEqual({ state: "unknown" });
  });
  it.each([null, undefined, "0", -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])("never coerces malformed count %j to zero", (v) => {
    expect(recordedCount(v)).toBeNull();
  });
  it("keeps settings, queue and actual historical failures independent", () => {
    const passed = connectionEvidence(baseline);
    expect(passed).toMatchObject({ enabled: true, queued: 3, attention: false, noRecordedFailures: true });
    expect(connectionEvidence(fixtures[1])).toMatchObject({ enabled: false, attention: true, noRecordedFailures: false });
    expect(connectionEvidence(fixtures[2])).toMatchObject({ attention: true, noRecordedFailures: false });
    expect(connectionEvidence(fixtures[4])).toMatchObject({ enabled: null, queued: null, failed: null, errors: null, attention: false, noRecordedFailures: false });
    expect(matchesEvidence("not-tested", connectionEvidence(fixtures[3]))).toBe(true);
    expect(matchesEvidence("not-tested", connectionEvidence(fixtures[4]))).toBe(false);
    expect(matchesEvidence("off", connectionEvidence(fixtures[4]))).toBe(false);
  });
});

describe("provisioning list evidence", () => {
  it("filters locally in original order with recorded evidence only and retains links", async () => {
    route();
    render(<ProvisioningApps />);
    await screen.findByText("Atlas",{exact:true});
    const cards = () => within(screen.getByTestId("app-list")).getAllByRole("link");
    expect(cards().map((c) => c.getAttribute("href"))).toEqual([1,2,3,4,5].map(id => "/admin/app-provisioning/" + id));
    const elements = screen.getAllByTestId("connection-evidence");
    expect(within(elements[0]).getByText("Last recorded test passed")).toBeVisible();
    expect(within(elements[0]).getByText("2026-12-20 12:30:45.123456 UTC")).toHaveAttribute("datetime","2026-12-20T12:30:45.123456Z");
    expect(within(elements[1]).getByText("Last recorded test failed")).toBeVisible();
    expect(within(cards()[1]).getByText("Off")).toBeVisible();
    expect(within(elements[3]).getByText("No recorded test result (not tested or reset)")).toBeVisible();
    expect(within(elements[4]).getByText("Recorded test result unknown")).toBeVisible();
    expect(within(elements[4]).getAllByText("Unknown")).toHaveLength(3);
    for (const panel of elements) expect(panel).not.toHaveTextContent(/PRIVATE_DIAGNOSTIC|https:\/\//);
    expect(screen.queryByTestId("add-app")).not.toBeInTheDocument();
    const prior = mockHttp.mock.calls.length;
    for (const [filter,count,ids] of [
      ["Needs attention",2,[2,3]],["Not tested",1,[4]],["Enabled",2,[1,3]],["Off",2,[2,4]],["All",5,[1,2,3,4,5]],
    ] as const) {
      const button = screen.getByRole("button",{name:filter+" "+count});
      fireEvent.click(button);
      expect(button).toHaveAttribute("aria-pressed","true");
      expect(cards().map(c=>c.getAttribute("href"))).toEqual(ids.map(id=>"/admin/app-provisioning/"+id));
    }
    expect(mockHttp.mock.calls).toHaveLength(prior);
    expect(mockHttp.mock.calls.map(c=>c[0]).sort()).toEqual(["/admin/provisioning-apps","/admin/provisioning-apps/presets","/me/admin-access"].sort());
  });
  it("keeps existing write-only create affordance and no-match state", async () => {
    route([baseline],"write");
    render(<ProvisioningApps />);
    await screen.findByText("Atlas",{exact:true});
    expect(screen.getByTestId("add-app")).toBeVisible();
    fireEvent.click(screen.getByRole("button",{name:"Needs attention 0"}));
    expect(screen.getByText("No applications match this filter.")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("0 of 1 loaded apps");
    expect(screen.queryByTestId("no-apps")).not.toBeInTheDocument();
  });
  it("preserves valid baseline URLs but renders malformed URL and connection type safely", async () => {
    route([baseline, { ...baseline, id: 2, name: "Malformed", kind: "unexpected", base_url: { diagnostic: "PRIVATE_DIAGNOSTIC" } }]);
    render(<ProvisioningApps />);
    await screen.findByText("Malformed",{exact:true});
    const cards = within(screen.getByTestId("app-list")).getAllByRole("link");
    expect(cards[0]).toHaveTextContent("SCIM 2.0 · https://baseline.example.test");
    expect(cards[1]).toHaveTextContent("Connection type unknown · URL unknown");
    expect(cards[1]).not.toHaveTextContent(/PRIVATE_DIAGNOSTIC|REST gateway/);
    expect(cards[1]).toHaveAttribute("href","/admin/app-provisioning/2");
  });
  it("shows empty and unavailable data distinctly, without diagnostic messages", async () => {
    route([]);
    const first = render(<ProvisioningApps />);
    expect(await screen.findByTestId("no-apps")).toBeVisible();
    first.unmount();
    route(null);
    render(<ProvisioningApps />);
    expect(await screen.findByText("Could not load provisioning apps. Connection evidence is unavailable.")).toBeVisible();
    expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
    expect(screen.queryByTestId("app-list")).not.toBeInTheDocument();
  });
  it("does not render a stale first response from a retired effect", async () => {
    let resolveOld!: (value: unknown) => void;
    const old = new Promise(resolve => { resolveOld = resolve; });
    let reads = 0;
    mockHttp.mockImplementation(async path => {
      if (path === "/admin/provisioning-apps") return reads++ === 0 ? old : { items: [] };
      if (path === "/me/admin-access") return { access: { applications: "read" } };
      if (path === "/admin/provisioning-apps/presets") return { items: [], available: true };
      throw new Error("Unexpected request");
    });
    render(<StrictMode><ProvisioningApps /></StrictMode>);
    await waitFor(() => expect(reads).toBe(2));
    expect(await screen.findByTestId("no-apps")).toBeVisible();
    await act(async () => resolveOld({ items: [baseline] }));
    expect(screen.queryByText("Atlas",{exact:true})).not.toBeInTheDocument();
    expect(screen.getByTestId("no-apps")).toBeVisible();
  });
});
