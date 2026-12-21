import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import AuditPage from "@/app/admin/audit/page";

const api = vi.hoisted(() => ({ http: vi.fn() }));
vi.mock("@/lib/http", async (original) => ({ ...await original<typeof import("@/lib/http")>(), http: api.http }));
vi.mock("@/lib/api", () => ({ API_URL: "http://127.0.0.1:8000" }));

const rows = { Resources: [], totalResults: 50 };
const filters = () => api.http.mock.calls.flatMap(([url]) => url.startsWith("/admin/audit?") ? [new URL(url, "http://localhost").searchParams] : []);
const latest = () => filters().at(-1)!;
const select = () => screen.getByRole("combobox", { name: "Time range" });
const from = () => screen.getByRole("textbox", { name: "From UTC" });
const through = () => screen.getByRole("textbox", { name: "Through UTC" });
const apply = () => fireEvent.click(screen.getByRole("button", { name: "Apply range" }));
const change = (element: HTMLElement, value: string) => fireEvent.change(element, { target: { value } });
const tick = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(300); }); };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-21T17:00:00Z"));
  localStorage.clear();
  window.history.replaceState({}, "", "/");
  api.http.mockReset().mockImplementation(async (url: string) => url.endsWith("/actions") ? { items: ["FIXTURE_ACTION"] } : rows);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  window.history.replaceState({}, "", "/");
});

it("does not fetch when opening or drafting an invalid, impossible, inverted or offset-bearing UTC range", async () => {
  render(<AuditPage />);
  await tick();
  change(select(), "7d");
  await tick();
  const reads = filters().length;
  const oldSince = latest().get("since");
  change(select(), "custom");
  expect(screen.getByText("Current window: Last 7 days.")).toBeVisible();
  change(from(), "2026-12-01 16:04");
  apply();
  expect(screen.getByRole("alert")).toHaveTextContent("Enter two valid UTC dates");
  expect(through()).toHaveAttribute("aria-invalid", "true");
  for (const invalid of ["2026-02-30 12:30", "2026-01-01 24:00", "2026-01-01 12:30:05.100-06:00", "0000-01-01 10:00"]) {
    change(through(), "2026-12-02 16:04");
    change(from(), invalid);
    apply();
    expect(screen.getByRole("alert")).toHaveTextContent("Enter two valid UTC dates");
  }
  change(from(), "2026-12-03 16:04");
  apply();
  expect(screen.getByRole("alert")).toHaveTextContent("From UTC must not be later than Through UTC.");
  await tick();
  expect(filters()).toHaveLength(reads);
  expect(latest().get("since")).toBe(oldSince);
  expect(latest().has("until")).toBe(false);
});

it("reuses exact inclusive millisecond bounds for list, next page and explicit CSV while draft edits have no effect", async () => {
  window.history.replaceState({}, "", "/?action=FIXTURE_ACTION&target_type=user&target_id=4");
  const fetcher = vi.fn().mockResolvedValue(new Response("fixture", { headers: { "X-Truncated": "true" } }));
  vi.stubGlobal("fetch", fetcher);
  const create = vi.fn(() => "blob:fixture");
  const revoke = vi.fn();
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  URL.createObjectURL = create;
  URL.revokeObjectURL = revoke;
  const linkClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  try {
    render(<AuditPage />);
    await tick();
    change(screen.getByLabelText("Search events"), "synthetic query");
    await tick();
    change(select(), "custom");
    change(from(), "2024-02-29 03:45:06.007");
    change(through(), "2024-02-29T03:45:06.009");
    const preApply = filters().length;
    expect(fetcher).not.toHaveBeenCalled();
    await tick();
    expect(filters()).toHaveLength(preApply);
    apply();
    await tick();
    const since = "2024-02-29T03:45:06.007Z";
    const until = "2024-02-29T03:45:06.009Z";
    expect(latest().get("since")).toBe(since);
    expect(latest().get("until")).toBe(until);
    expect(latest().get("startIndex")).toBe("1");
    expect(latest().get("q")).toBe("synthetic query");
    expect(latest().get("action")).toBe("FIXTURE_ACTION");
    expect(latest().get("target_type")).toBe("user");
    expect(latest().get("target_id")).toBe("4");
    expect(screen.getByText(/Applied UTC range \(inclusive\)/)).toBeVisible();
    expect(screen.getByText(/Custom ranges aren’t saved/)).toBeVisible();
    expect(screen.queryByTestId("audit-save-filter")).not.toBeInTheDocument();

    change(through(), "2024-02-29 03:45:06.900");
    await tick();
    expect(filters()).toHaveLength(preApply + 1);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await tick();
    expect(latest().get("since")).toBe(since);
    expect(latest().get("until")).toBe(until);
    expect(latest().get("startIndex")).toBe("26");

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Export CSV" })));
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, opts] = fetcher.mock.calls[0];
    const csv = new URL(url).searchParams;
    const listScope = new URLSearchParams(latest());
    listScope.delete("startIndex");
    listScope.delete("count");
    expect(Object.fromEntries(csv)).toEqual(Object.fromEntries(listScope));
    expect(opts).toEqual({ credentials: "include" });
    expect(linkClick).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledWith("blob:fixture");
    expect(screen.getByText(/newest 10,000 matching events/)).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Clear custom range" }));
    await tick();
    expect(select()).toHaveValue("any");
    expect(select()).toHaveFocus();
    expect(latest().get("startIndex")).toBe("1");
    expect(latest().get("q")).toBe("synthetic query");
    expect(latest().get("action")).toBe("FIXTURE_ACTION");
    expect(latest().has("since")).toBe(false);
    expect(latest().has("until")).toBe(false);
    expect(screen.getByTestId("audit-save-filter")).toBeVisible();
  } finally {
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
  }
});

it("allows equal endpoints and ignores an older response after applying a new window", async () => {
  let resolveFirst!: (data: unknown) => void;
  api.http.mockImplementation((url: string) => url.endsWith("/actions") ? Promise.resolve({ items: [] })
    : !url.includes("since=") ? new Promise((resolve) => { resolveFirst = resolve; }) : Promise.resolve({ Resources: [], totalResults: 0 }));
  render(<AuditPage />);
  await tick();
  change(select(), "custom");
  change(from(), "2026-12-17 07:08");
  change(through(), "2026-12-17 07:08");
  apply();
  await tick();
  expect(latest().get("since")).toBe("2026-12-17T07:08:00.000Z");
  expect(latest().get("until")).toBe(latest().get("since"));
  expect(screen.getByText("No events match.")).toBeVisible();
  await act(async () => resolveFirst({ Resources: [{
    id: 1, timestamp: "2026-12-11T00:00:00Z", action: "OLD_WINDOW",
  }], totalResults: 1 }));
  expect(screen.queryByText("OLD_WINDOW")).not.toBeInTheDocument();
  expect(screen.getByText("No events match.")).toBeVisible();
});
