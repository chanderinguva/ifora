import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import JobHistoryPage from "@/app/admin/recipes/jobs/page";

const api = vi.hoisted(() => ({ http: vi.fn() }));
vi.mock("next/navigation", async (original) => ({
  ...await original<typeof import("next/navigation")>(),
  usePathname: () => "/admin/recipes/jobs",
}));
vi.mock("@/lib/http", async (original) => ({ ...await original<typeof import("@/lib/http")>(), http: api.http }));

const path = "/admin/recipes/jobs";
const detail = (id: number) => ({
  id, mode: "live", status: id === 12 ? "queued" : "succeeded", recipe_name: "Fixture recipe", recipe_id: 4,
  version: 1, trigger_type: "manual", created_at: "2026-05-10T13:00:00Z",
  started_at: id === 12 ? null : "2026-05-10T13:15:00Z",
});

const detailCalls = () => api.http.mock.calls.filter(([url]) => /^\/admin\/recipes\/jobs\/[0-9]+$/.test(url));

function navigate(search: string) {
  window.history.replaceState(null, "", path + search);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

beforeEach(() => {
  navigate("");
  api.http.mockReset().mockImplementation(async (url: string) => {
    if (url.startsWith(path + "?")) return { totalResults: 2, Resources: [detail(11), detail(12)] };
    if (url === "/admin/recipes/status") return { worker_running: true };
    if (url === "/admin/recipes") return { items: [{ id: 4, name: "Fixture recipe" }] };
    return detail(Number(url.split("/").at(-1)));
  });
});
afterEach(() => { navigate(""); });

it("loads a linked job outside the visible list and copies only the canonical same-origin link", async () => {
  navigate("?recipe_id=4&unrelated=fixture&job_id=23");
  const clipboard = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: clipboard } });
  render(<JobHistoryPage />);
  expect(screen.queryByRole("button", { name: "Copy job link" })).not.toBeInTheDocument();
  expect(await screen.findByRole("heading", { name: "Job #23 · Fixture recipe" })).toBeInTheDocument();
  expect(screen.getByTestId("jobs-table")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Copy job link" }));
  expect(await screen.findByText("Job link copied.")).toBeInTheDocument();
  expect(clipboard).toHaveBeenCalledExactlyOnceWith(window.location.origin + path + "?job_id=23");
  expect(detailCalls()).toEqual([[path + "/23"]]);
});

it("shows actual start time for started jobs and no start time for queued jobs", async () => {
  navigate("?job_id=11");
  render(<JobHistoryPage />);
  const started = (await screen.findByText("#11", { exact: true })).closest("tr")!;
  const queued = screen.getByText("#12", { exact: true }).closest("tr")!;
  expect(started.querySelector("time")).toHaveAttribute("dateTime", detail(11).started_at);
  expect(within(queued).getByText("Not started")).toBeInTheDocument();
  expect((await screen.findByTestId("job-view")).querySelector("time"))
    .toHaveAttribute("dateTime", detail(11).started_at);

  fireEvent.click(within(queued).getByRole("button", { name: "Details" }));
  expect(await screen.findByRole("heading", { name: "Job #12 · Fixture recipe" })).toBeInTheDocument();
  const queuedDetail = within(screen.getByTestId("job-view"));
  expect(queuedDetail.getByText(/Not started/)).toBeInTheDocument();
  expect(screen.getByTestId("job-view").querySelector("time")).toBeNull();
});

it("preserves sibling parameters and supports Back, Forward, reload and close without posting", async () => {
  navigate("?recipe_id=4&tab=fixture");
  const { unmount } = render(<JobHistoryPage />);
  const row = (await screen.findByText("#11", { exact: true })).closest("tr")!;
  const historySize = window.history.length;
  fireEvent.click(within(row).getByRole("button", { name: "Details" }));
  expect(await screen.findByRole("heading", { name: "Job #11 · Fixture recipe" })).toBeInTheDocument();
  expect(window.location.search).toBe("?recipe_id=4&tab=fixture&job_id=11");
  expect(window.history.length).toBe(historySize + 1);
  window.history.back();
  await waitFor(() => expect(screen.queryByTestId("job-view")).not.toBeInTheDocument());
  expect(window.location.search).toBe("?recipe_id=4&tab=fixture");
  window.history.forward();
  expect(await screen.findByRole("heading", { name: "Job #11 · Fixture recipe" })).toBeInTheDocument();
  unmount();
  render(<JobHistoryPage />);
  expect(await screen.findByRole("heading", { name: "Job #11 · Fixture recipe" })).toBeInTheDocument();
  const before = detailCalls().length;
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(window.location.search).toBe("?recipe_id=4&tab=fixture");
  expect(window.history.length).toBe(historySize + 1);
  expect(screen.queryByTestId("job-view")).not.toBeInTheDocument();
  expect(detailCalls()).toHaveLength(before);
  expect(api.http.mock.calls.every(([, options]) => !options?.method || options.method === "GET")).toBe(true);
});

it.each(["", "?job_id=", "?job_id=0", "?job_id=-1", "?job_id=1.2", "?job_id=2147483648", "?job_id=11&job_id=11"])("does not fetch details with %s", async (search) => {
  navigate(search);
  render(<JobHistoryPage />);
  await screen.findByText("#11", { exact: true });
  expect(detailCalls()).toEqual([]);
  expect(screen.queryByRole("heading", { name: "Job details" })).not.toBeInTheDocument();
});

it.each([403, 404, 503])("uses the same unavailable panel for detail error %i", async (status) => {
  const base = api.http.getMockImplementation()!;
  api.http.mockReset().mockImplementation((url: string) =>
    url === path + "/23" ? Promise.reject(new Error(`Fixture detail error ${status}`)) : base(url),
  );
  navigate("?job_id=23");
  render(<JobHistoryPage />);
  expect(await screen.findByText("Job details unavailable")).toBeInTheDocument();
  expect(screen.queryByText(/Fixture detail error/)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Copy job link" })).not.toBeInTheDocument();
});

it("ignores stale reads across a selection change and a close", async () => {
  let first!: (job: ReturnType<typeof detail>) => void;
  let third!: (job: ReturnType<typeof detail>) => void;
  const base = api.http.getMockImplementation()!;
  api.http.mockImplementation((url: string) => {
    if (url === path + "/21") return new Promise((resolve) => { first = resolve; });
    if (url === path + "/23") return new Promise((resolve) => { third = resolve; });
    return base(url);
  });
  navigate("?job_id=21");
  render(<JobHistoryPage />);
  expect(await screen.findByText("Loading job details…")).toBeInTheDocument();
  act(() => navigate("?job_id=22"));
  expect(await screen.findByRole("heading", { name: "Job #22 · Fixture recipe" })).toBeInTheDocument();
  await act(async () => first(detail(21)));
  expect(screen.queryByText(/^Job #21/)).not.toBeInTheDocument();
  act(() => navigate("?job_id=23"));
  expect(await screen.findByText("Loading job details…")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await act(async () => third(detail(23)));
  expect(screen.queryByTestId("job-view")).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Job details" })).not.toBeInTheDocument();
});

