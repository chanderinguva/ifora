import { act, fireEvent, render, screen, within } from "@testing-library/react";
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
  expect(within(row).getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["2026-12-17 20:00:00", "#1", "3", "1", "2", "No"]);
  expect(screen.getByText("2 recorded runs in this UTC window")).toBeInTheDocument();
  expect(screen.getByRole("region", { name: "Recorded import summaries" })).toHaveAttribute("tabindex", "0");
  expect(within(row).getByRole("cell", { name: "2" }).querySelector("span")).toHaveClass("text-warn");
  const unavailable = screen.getByText("Counts unavailable for this run").closest("tr")!;
  expect(within(unavailable).getByRole("cell", { name: "#2" })).toBeInTheDocument();
  expect(screen.getByRole("link")).toHaveAttribute("href", "/admin/audit?action=USERS_IMPORTED");
});

it("offers retry and reloads when the date range changes", async () => {
  api.http.mockRejectedValueOnce(new Error()).mockResolvedValue({ items: [], total: 0 });
  render(<DirectoryImportsPage />);
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("No recorded import summaries in this date range.")).toBeInTheDocument();
  expect(screen.getByText("0 recorded runs in this UTC window")).toBeInTheDocument();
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

const anchor = "2026-12-17T21:00:00Z";
const mixedRow = { id: 1, timestamp: "2026-12-17T20:00:00Z", mode: "mixed", counts: null,
  mixed_counts: { selected: 7, created: 2, updated: 5 } };
const legacyRow = { id: 2, timestamp: "2026-12-16T20:00:00Z",
  counts: { processed: 10, created: 4, not_created: 6, invitations_requested: true } };
const base = "/admin/audit/reports/directory-imports?";
function changeMode(value: "mixed" | "create_only") {
  fireEvent.change(screen.getByLabelText("Import mode"), { target: { value } });
}

it("opts into mixed counts only, keeps distinct log shortcuts and resets pagination by mode", async () => {
  api.http.mockImplementation(async (path: string) => path.includes("mode=mixed")
    ? { items: [mixedRow], total: 27, as_of: anchor }
    : { items: [legacyRow], total: 26, as_of: anchor });
  render(<DirectoryImportsPage />);
  expect(screen.getByLabelText("Import mode")).toHaveValue("create_only");
  expect(await screen.findByRole("columnheader", { name: "Processed" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /create-only summaries/ })).toHaveAttribute("href", "/admin/audit?action=USERS_IMPORTED");
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(await screen.findByText("Page 2")).toBeInTheDocument();
  changeMode("mixed");
  const mixed = (await screen.findByText("2026-12-17 20:00:00")).closest("tr")!;
  expect(within(mixed).getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["2026-12-17 20:00:00", "#1", "7", "2", "5"]);
  expect(screen.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["Completed (UTC)", "Summary event ID", "Selected", "Created", "Updated"]);
  expect(screen.getByText("27 recorded runs in this UTC window")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /mixed summaries/ })).toHaveAttribute("href", "/admin/audit?action=USERS_MIXED_IMPORTED");
  expect(screen.getByText("Page 1")).toBeInTheDocument();
  expect(api.http).toHaveBeenLastCalledWith(base + "days=7&page=1&mode=mixed");
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(await screen.findByText("Page 2")).toBeInTheDocument();
  expect(api.http).toHaveBeenLastCalledWith(base + "days=7&page=2&as_of=2026-12-17T21%3A00%3A00Z&mode=mixed");
  changeMode("create_only");
  expect(await screen.findByText("2026-12-16 20:00:00")).toBeInTheDocument();
  expect(screen.getByText("Page 1")).toBeInTheDocument();
  expect(api.http).toHaveBeenLastCalledWith(base + "days=7&page=1");
});

it("does not show late or mismatched summaries and renders malformed mixed data as unavailable", async () => {
  let resolveLegacy!: (data: unknown) => void;
  const malformed = { ...mixedRow, id: 3, timestamp: "2026-12-15T20:00:00Z", mixed_counts: { selected: 7, created: true, updated: 6, raw: "should never render" } };
  const future = { ...mixedRow, id: 4, timestamp: "2026-12-14T20:00:00Z", mode: "future" };
  const incomplete = { ...mixedRow, id: 5, timestamp: "2026-12-13T20:00:00Z", mixed_counts: { selected: 7, created: 2, updated: 6 } };
  const validWithZero = { ...mixedRow, id: 6, timestamp: "2026-12-12T20:00:00Z", mixed_counts: { selected: 7, created: 0, updated: 7 } };
  const allZero = { ...mixedRow, id: 7, timestamp: "2026-12-11T20:00:00Z", mixed_counts: { selected: 0, created: 0, updated: 0 } };
  api.http.mockReturnValueOnce(new Promise((resolve) => { resolveLegacy = resolve; }))
    .mockResolvedValueOnce({ items: [legacyRow, malformed, future, incomplete, validWithZero, allZero], total: 6, as_of: anchor });
  render(<DirectoryImportsPage />);
  changeMode("mixed");
  expect(await screen.findAllByText("Counts unavailable for this run")).toHaveLength(4);
  const valid = screen.getByText("2026-12-12 20:00:00").closest("tr")!;
  expect(within(valid).getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["2026-12-12 20:00:00", "#6", "7", "0", "7"]);
  const zero = screen.getByText("2026-12-11 20:00:00").closest("tr")!;
  expect(within(zero).getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["2026-12-11 20:00:00", "#7", "0", "0", "0"]);
  await act(async () => resolveLegacy({ items: [{ ...legacyRow, timestamp: "2026-12-10T20:00:00Z" }], total: 1, as_of: anchor }));
  expect(screen.queryByText("2026-12-10 20:00:00")).not.toBeInTheDocument();
  expect(screen.queryByText("should never render")).not.toBeInTheDocument();
});
