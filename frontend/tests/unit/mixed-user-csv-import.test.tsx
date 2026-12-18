import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { MixedImportWarning, type MixedApplyStatus } from "@/components/mixed-user-csv-import";
import { ImportPanel } from "@/components/user-csv";
import { ApiError } from "@/lib/http";

const api = vi.hoisted(() => ({ http: vi.fn() }));
vi.mock("@/lib/http", async (original) => ({ ...await original<typeof import("@/lib/http")>(), http: api.http }));

const previewPath = "/admin/users/mixed-import/preview";
const applyPath = "/admin/users/mixed-import/apply";
const csv = "id,email,first_name\n1,fixture@example.test,Name";
const plan = { total: 4, plan_id: "reviewed", results: [
  { line: 2, status: "update", profile_changes: ["first_name"], group_additions: ["Fixture team"] },
  { line: 3, status: "create", profile_changes: [], group_additions: [] },
  { line: 4, status: "unchanged", profile_changes: [], group_additions: [] },
  { line: 5, status: "unavailable", errors: ["raw fixture reason"], profile_changes: ["last_name"], group_additions: ["raw fixture group"] },
] };
const applyButton = () => screen.getByRole("button", { name: "Apply selected rows" });
const review = () => screen.getByRole("checkbox", { name: /I reviewed the selected rows/ });

function mount() {
  const imported = vi.fn();
  render(<ImportPanel onClose={vi.fn()} onImported={imported} onError={vi.fn()} />);
  return imported;
}

async function pick(value: string) {
  await act(async () => {
    fireEvent.change(screen.getByLabelText("Mixed users CSV file"), {
      target: { files: [{ name: "fixture.csv", text: async () => value }] },
    });
  });
}

async function openAndCheck() {
  fireEvent.click(screen.getByRole("button", { name: "Create and update users" }));
  await pick(csv);
  fireEvent.click(screen.getByRole("button", { name: "Preview CSV" }));
  await screen.findByText(/4 rows: 1 create/);
}

beforeEach(() => {
  api.http.mockReset().mockImplementation((path: string) => path === "/admin/users/import-columns"
    ? Promise.resolve({ columns: [], ignored_on_import: [], max_rows: 500, email_configured: true })
    : Promise.resolve(plan));
});

it("defaults to create-only, calls no mixed route until preview, and applies only selected and confirmed updates", async () => {
  const user = userEvent.setup();
  const imported = mount();
  expect(screen.getByRole("button", { name: "Create new users" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "Create and update users" }));
  await pick(csv);
  expect(api.http.mock.calls).toEqual([["/admin/users/import-columns"]]);
  screen.getByRole("button", { name: "Preview CSV" }).focus();
  await user.keyboard("{Enter}");
  expect(await screen.findByText(/4 rows: 1 create/)).toHaveTextContent("No changes were made.");
  expect(screen.getByText("Line 4: Unchanged")).toBeVisible();
  expect(screen.getByText("Line 5: Needs attention")).toBeVisible();
  expect(screen.queryByText(/raw fixture/)).not.toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: "Line 3: Create" })).toBeDisabled();
  const update = screen.getByRole("checkbox", { name: "Line 2: Update" });
  expect(update).not.toBeChecked();
  expect(applyButton()).toBeDisabled();
  fireEvent.click(update);
  expect(applyButton()).toBeDisabled();
  fireEvent.click(review());
  api.http.mockResolvedValueOnce({ import_id: "receipt", results: [{ line: 2, status: "updated" }] });
  applyButton().focus();
  await user.keyboard("{Enter}");
  expect(await screen.findByText("Import committed: 0 created, 1 updated.")).toBeVisible();
  expect(screen.getByText("Line 2: Updated")).toBeVisible();
  expect(api.http.mock.calls).toEqual([
    ["/admin/users/import-columns"],
    [previewPath, { method: "POST", body: { csv } }],
    [applyPath, { method: "POST", body: { csv, plan_id: "reviewed", selected_lines: [2], allow_create: false } }],
  ]);
  expect(imported).toHaveBeenCalledTimes(1);
});

it("requires independent create opt-in, clears revoked selections and confirms exact staged creates", async () => {
  mount();
  await openAndCheck();
  const create = screen.getByRole("checkbox", { name: "Line 3: Create" });
  const opt = screen.getByRole("checkbox", { name: "Allow selected new users to be created as staged, without invitations" });
  fireEvent.click(opt);
  fireEvent.click(create);
  fireEvent.click(review());
  expect(applyButton()).toBeEnabled();
  fireEvent.click(opt);
  expect(create).toBeDisabled();
  expect(create).not.toBeChecked();
  expect(applyButton()).toBeDisabled();
  fireEvent.click(opt);
  fireEvent.click(create);
  fireEvent.click(review());
  api.http.mockResolvedValueOnce({ import_id: "receipt", results: [{ line: 3, status: "created" }] });
  fireEvent.click(applyButton());
  expect(await screen.findByText("Import committed: 1 created, 0 updated.")).toBeVisible();
  expect(api.http).toHaveBeenLastCalledWith(applyPath, { method: "POST", body: { csv, plan_id: "reviewed", selected_lines: [3], allow_create: true } });
});

it("ignores a late preview after a replacement file and resets approval when the selection changes", async () => {
  mount();
  fireEvent.click(screen.getByRole("button", { name: "Create and update users" }));
  await pick(csv);
  let settle!: (data: typeof plan) => void;
  api.http.mockReturnValueOnce(new Promise<typeof plan>((r) => { settle = r; }));
  fireEvent.click(screen.getByRole("button", { name: "Preview CSV" }));
  await pick("email,first_name\nsecond@example.test,New");
  await act(async () => { settle(plan); });
  expect(screen.queryByRole("button", { name: "Apply selected rows" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Preview CSV" }));
  const update = await screen.findByRole("checkbox", { name: "Line 2: Update" });
  fireEvent.click(update);
  fireEvent.click(review());
  fireEvent.click(update);
  fireEvent.click(update);
  expect(review()).not.toBeChecked();
  expect(applyButton()).toBeDisabled();
});

it.each(["unknown", "malformed", "stale"])("does not retry a %s outcome or call any legacy importer", async (kind) => {
  mount();
  await openAndCheck();
  fireEvent.click(screen.getByRole("checkbox", { name: "Line 2: Update" }));
  fireEvent.click(review());
  if (kind === "malformed") api.http.mockResolvedValueOnce({ import_id: "receipt", results: [{ line: 50, status: "created" }] });
  else api.http.mockRejectedValueOnce(kind === "stale"
    ? new ApiError(409, "The approved preview is no longer current. Check the file again.")
    : new Error("unknown response with raw fixture details"));
  fireEvent.click(applyButton());
  const alert = await screen.findByRole("alert");
  expect(screen.queryByRole("button", { name: "Apply selected rows" })).not.toBeInTheDocument();
  expect(alert).not.toHaveTextContent("raw fixture details");
  if (kind === "stale") {
    expect(alert).toHaveTextContent("This plan was not applied");
    expect(screen.getByRole("button", { name: "Preview CSV" })).toBeEnabled();
  } else {
    expect(alert).toHaveTextContent("could not confirm the mixed import outcome");
    expect(screen.getByRole("button", { name: "Preview CSV" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "I checked the directory" }));
    expect(screen.getByRole("button", { name: "Preview CSV" })).toBeDisabled();
  }
  expect(api.http.mock.calls.map(([path]) => path)).toEqual(["/admin/users/import-columns", previewPath, applyPath]);
});

it("does not arm approval for malformed plans", async () => {
  mount();
  fireEvent.click(screen.getByRole("button", { name: "Create and update users" }));
  await pick(csv);
  api.http.mockResolvedValueOnce({ ...plan, results: [...plan.results.slice(0, 3), { ...plan.results[3], status: ["create"] }] });
  fireEvent.click(screen.getByRole("button", { name: "Preview CSV" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not build a mixed preview");
  expect(screen.queryByRole("button", { name: "Apply selected rows" })).not.toBeInTheDocument();
});

it("retains the unknown status and request block across panel close and reopen", async () => {
  function PageHarness() {
    const [status, setStatus] = useState<MixedApplyStatus>("idle");
    const [open, setOpen] = useState(true);
    return open ? <ImportPanel onClose={() => setOpen(false)} onImported={vi.fn()} onError={vi.fn()}
      mixedStatus={status} onMixedStatus={setStatus} /> : <>
      {status === "uncertain" && <MixedImportWarning onAcknowledge={() => setStatus("idle")} />}
      <button type="button" onClick={() => setOpen(true)}>Reopen import</button>
    </>;
  }
  render(<PageHarness />);
  await openAndCheck();
  fireEvent.click(screen.getByRole("checkbox", { name: "Line 2: Update" }));
  fireEvent.click(review());
  let reject!: (error: Error) => void;
  api.http.mockReturnValueOnce(new Promise((_resolve, no) => { reject = no; }));
  fireEvent.click(applyButton());
  expect(screen.getByRole("button", { name: "Close" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Create new users" })).toBeDisabled();
  await act(async () => { reject(new Error("simulated disconnected response")); });
  expect(await screen.findByRole("alert")).toHaveTextContent("could not confirm the mixed import outcome");
  expect(screen.getByRole("button", { name: "Create new users" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Check the directory");
  fireEvent.click(screen.getByRole("button", { name: "Reopen import" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Check the directory");
  expect(screen.getByLabelText("CSV file")).toBeDisabled();
  expect(screen.getByRole("button", { name: "Check file" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Create and update users" })).toBeDisabled();
  expect(api.http.mock.calls.filter(([path]) => path === applyPath)).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "I checked the directory" }));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Create and update users" }));
  expect(screen.getByRole("button", { name: "Preview CSV" })).toBeDisabled();
});

it("explains unsupported group additions only for the fixed supported row detail", async () => {
  mount();
  api.http.mockImplementation((endpoint: string) => endpoint === previewPath ? Promise.resolve({
    ...plan, results: [...plan.results.slice(0, 3), { ...plan.results[3], errors: [
      "Group additions are unavailable in mixed import. Use the separately reviewed group tools.",
      "untrusted raw row details",
    ] }],
  }) : Promise.resolve({ columns: [], ignored_on_import: [], max_rows: 500, email_configured: true }));
  await openAndCheck();
  expect(screen.getByText(/Use the group tools to review and add memberships separately/)).toBeVisible();
  expect(screen.queryByText(/untrusted raw row details/)).not.toBeInTheDocument();
});

it("explains explicit create identifiers and maps only the exact fixed row reason", async () => {
  mount();
  api.http.mockImplementation((path: string) => path === previewPath
    ? Promise.resolve({ ...plan, results: plan.results.map((row) => row.line === 5 ? {
      ...row,
      errors: ["A new user needs valid names and both an explicit email and username that are not in use.", "raw fixture reason"],
    } : row) })
    : Promise.resolve({ columns: [], ignored_on_import: [], max_rows: 500, email_configured: true }));
  await openAndCheck();
  expect(screen.getByText(/To create a user, provide a first name, last name, unused email, and unused username/)).toBeVisible();
  expect(screen.getByText(/Add a first name, last name, unused email, and unused username/)).toBeVisible();
  expect(screen.queryByText(/raw fixture reason/)).not.toBeInTheDocument();
  expect(screen.queryByRole("checkbox", { name: /Line 5/ })).not.toBeInTheDocument();
});
