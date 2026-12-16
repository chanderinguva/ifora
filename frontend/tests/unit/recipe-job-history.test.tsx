import { render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import JobHistoryPage from "@/app/admin/recipes/jobs/page";

const api = vi.hoisted(() => ({ http: vi.fn() }));
vi.mock("next/navigation", async (original) => ({
  ...await original<typeof import("next/navigation")>(),
  usePathname: () => "/admin/recipes/jobs",
}));
vi.mock("@/lib/http", async (original) => ({ ...await original<typeof import("@/lib/http")>(), http: api.http }));

it("shows pending approvals and normal waits with the appropriate time, without changing actions", async () => {
  const deadline = "2026-05-10T12:00:00Z";
  const next = "2026-05-10T13:00:00Z";
  const approval = { step_id: "review", message: "Review the synthetic job", requested_at: next, expires_at: deadline, decision: null };
  const base = { mode: "live", recipe_name: "Fixture recipe", trigger_type: "manual", version: 1, created_at: next, status: "waiting" };
  api.http.mockImplementation((path: string) => {
    if (path.startsWith("/admin/recipes/jobs")) return Promise.resolve({
      totalResults: 5,
      Resources: [
        { ...base, id: 1, approval, next_run_at: next },
        { ...base, id: 2, approval: null, next_run_at: next },
        { ...base, id: 3, approval: { ...approval, decision: "approved" }, next_run_at: null },
        { ...base, id: 4, status: "succeeded", approval: null, next_run_at: next },
        { ...base, id: 5, approval: { ...approval, expires_at: undefined }, next_run_at: next },
      ],
    });
    if (path === "/admin/recipes/status") return Promise.resolve({ worker_running: true });
    return Promise.resolve({ items: [] });
  });
  render(<JobHistoryPage />);
  await screen.findByText("#1");
  const row = (id: number) => within(screen.getByText(`#${id}`, { exact: true }).closest("tr")!);
  expect(row(1).getByText("Needs approval")).toBeInTheDocument();
  expect(row(1).getByText(/^Deadline:/)).toHaveAttribute("datetime", deadline);
  expect(row(1).queryByText(/^Next check:/)).not.toBeInTheDocument();
  expect(row(2).getByText("Waiting to resume")).toBeInTheDocument();
  expect(row(2).getByText(/^Next check:/)).toHaveAttribute("datetime", next);
  for (const id of [1, 2, 3, 5]) {
    expect(row(id).getByRole("button", { name: "Approve" })).toBeInTheDocument();
    expect(row(id).getByRole("button", { name: "Deny" })).toBeInTheDocument();
  }
  expect(row(3).getByText("Waiting to resume")).toBeInTheDocument();
  expect(row(3).queryByText(/^Next check:/)).not.toBeInTheDocument();
  expect(row(4).getByText("succeeded")).toBeInTheDocument();
  expect(row(4).queryByText(/^Next check:/)).not.toBeInTheDocument();
  expect(row(5).getByText("Needs approval")).toBeInTheDocument();
  expect(row(5).queryByText(/^Deadline:|^Next check:/)).not.toBeInTheDocument();
  expect(api.http.mock.calls.every(([, options]) => !options?.method || options.method === "GET")).toBe(true);
});
