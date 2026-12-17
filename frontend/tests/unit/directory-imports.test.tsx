import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import DirectoryImportsPage from "@/app/admin/reports/directory-imports/page";

const api = vi.hoisted(() => ({ http: vi.fn() }));
vi.mock("@/lib/http", () => ({ http: api.http }));
beforeEach(() => { api.http.mockReset(); });

it("shows summary counts, unavailable counts, and the existing System Log filter", async () => {
  api.http.mockResolvedValue({ items: [
    { id: 1, timestamp: "2026-12-17T20:00:00Z", counts: { processed: 3, created: 1, not_created: 2, invitations_requested: false } },
    { id: 2, timestamp: "2026-12-16T20:00:00Z", counts: null },
  ], total: 2 });
  render(<DirectoryImportsPage />);
  const row = (await screen.findByText("2026-12-17 20:00:00")).closest("tr")!;
  expect(within(row).getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["2026-12-17 20:00:00", "3", "1", "2", "No"]);
  expect(screen.getByText("Counts unavailable for this run")).toBeInTheDocument();
  expect(screen.getByRole("link")).toHaveAttribute("href", "/admin/audit?action=USERS_IMPORTED");
});

it("offers retry and reloads when the date range changes", async () => {
  api.http.mockRejectedValueOnce(new Error()).mockResolvedValue({ items: [], total: 0 });
  render(<DirectoryImportsPage />);
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("No recorded import summaries in this date range.")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Date range"), { target: { value: "30" } });
  expect(api.http).toHaveBeenLastCalledWith("/admin/audit/reports/directory-imports?days=30&page=1");
});

it("reuses the server UTC anchor across pages and resets it for a different range", async () => {
  api.http.mockResolvedValue({
    items: [{ id: 1, timestamp: "2026-12-17T20:00:00Z", counts: null }], total: 26,
    as_of: "2026-12-17T21:00:00Z",
  });
  render(<DirectoryImportsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Next" }));
  expect(api.http).toHaveBeenLastCalledWith("/admin/audit/reports/directory-imports?days=7&page=2&as_of=2026-12-17T21%3A00%3A00Z");
  fireEvent.change(screen.getByLabelText("Date range"), { target: { value: "30" } });
  expect(api.http).toHaveBeenLastCalledWith("/admin/audit/reports/directory-imports?days=30&page=1");
});
