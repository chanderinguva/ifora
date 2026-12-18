import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/http";
import { ImportPanel } from "@/components/user-csv";

const api = vi.hoisted(() => ({ http: vi.fn() }));
vi.mock("@/lib/http", async (original) => ({ ...await original<typeof import("@/lib/http")>(), http: api.http }));

const path = "/admin/users/update-preview";
const fixture = {
  total: 3,
  results: [
    { line: 2, status: "proposed", errors: [], profile_changes: ["first_name", "unexpected@example.test"], group_additions: ["Design"] },
    { line: 3, status: "unchanged", errors: [], profile_changes: [], group_additions: [] },
    { line: 4, status: "unavailable", errors: ["Update unavailable."], profile_changes: ["last_name"], group_additions: ["Unapproved group"] },
  ],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
function chooseFile(text: Promise<string>) {
  fireEvent.change(screen.getByLabelText("Existing-user CSV file"), {
    target: { files: [{ name: "fixture.csv", text: () => text }] },
  });
}
const check = () => screen.getByRole("button", { name: "Check for proposed updates" });
const enablePreview = () => fireEvent.click(screen.getByRole("button", { name: "Preview existing-user updates" }));
const enableCreate = () => fireEvent.click(screen.getByRole("button", { name: "Create new users" }));
function mount() {
  const onImported = vi.fn();
  render(<ImportPanel onClose={vi.fn()} onImported={onImported} onError={vi.fn()} />);
  return onImported;
}

beforeEach(() => {
  api.http.mockReset().mockImplementation((url: string) => url === "/admin/users/import-columns"
    ? Promise.resolve({ columns: [], ignored_on_import: [], max_rows: 500, email_configured: true })
    : Promise.resolve(fixture));
});

it("keeps create-only default, preserves its draft and never previews merely by switching modes", async () => {
  mount();
  expect(screen.getByRole("button", { name: "Create new users" })).toHaveAttribute("aria-pressed", "true");
  await act(async () => {
    fireEvent.change(screen.getByLabelText("CSV file"), {
      target: { files: [{ name: "create.csv", text: async () => "first_name,last_name\nOne,Two" }] },
    });
  });
  expect(screen.getByRole("button", { name: "Check file" })).toBeEnabled();
  enablePreview();
  expect(check()).toBeDisabled();
  expect(screen.queryByRole("button", { name: /^Import(?: |$)/ })).not.toBeInTheDocument();
  enableCreate();
  expect(screen.getByRole("button", { name: "Check file" })).toBeEnabled();
  expect(api.http.mock.calls).toEqual([["/admin/users/import-columns"]]);
});

it("explicitly posts only the CSV to the preview endpoint and displays safe field labels without apply", async () => {
  const onImported = mount();
  enablePreview();
  const csv = "email,first_name,groups\nfixture@example.test,Example,Design";
  await act(async () => { chooseFile(Promise.resolve(csv)); });
  expect(api.http.mock.calls).toEqual([["/admin/users/import-columns"]]);
  fireEvent.click(check());
  expect(await screen.findByText(/3 rows checked: 1 proposed, 1 unchanged, 1 unavailable/)).toHaveTextContent("No changes were made.");
  const rows = within(screen.getByRole("list", { name: "CSV preview rows" }));
  expect(rows.getByText("Line 2: Proposed update")).toBeVisible();
  expect(rows.getByText("First name would change")).toBeVisible();
  expect(rows.getByText("Groups to add: Design")).toBeVisible();
  expect(rows.getByText("Line 3: No changes proposed")).toBeVisible();
  expect(rows.getByText("Line 4: Unavailable")).toBeVisible();
  expect(rows.queryByText(/Example|unexpected@example|Unapproved/)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /apply|^import(?: |$)/i })).not.toBeInTheDocument();
  expect(api.http.mock.calls).toEqual([
    ["/admin/users/import-columns"],
    [path, { method: "POST", body: { csv } }],
  ]);
  expect(onImported).not.toHaveBeenCalled();
  enableCreate();
  enablePreview();
  expect(screen.queryByRole("list", { name: "CSV preview rows" })).not.toBeInTheDocument();
  expect(check()).toBeDisabled();
  expect(api.http).toHaveBeenCalledTimes(2);
});

it("drops stale file reads and stale results when a newer file is selected", async () => {
  mount();
  enablePreview();
  const obsoleteFile = deferred<string>();
  chooseFile(obsoleteFile.promise);
  await act(async () => { chooseFile(Promise.resolve("second CSV")); });
  await act(async () => { obsoleteFile.resolve("old CSV"); });
  const obsoletePreview = deferred<typeof fixture>();
  api.http.mockReturnValueOnce(obsoletePreview.promise);
  fireEvent.click(check());
  expect(api.http).toHaveBeenLastCalledWith(path, { method: "POST", body: { csv: "second CSV" } });
  await act(async () => { chooseFile(Promise.resolve("third CSV")); });
  api.http.mockResolvedValueOnce({ total: 1, results: [
    { line: 2, status: "proposed", errors: [], profile_changes: ["last_name"], group_additions: [] },
  ] });
  fireEvent.click(check());
  expect(await screen.findByText("Last name would change")).toBeVisible();
  await act(async () => { obsoletePreview.resolve(fixture); });
  expect(screen.queryByText("First name would change")).not.toBeInTheDocument();
  expect(screen.getByText("Last name would change")).toBeVisible();
  expect(api.http).toHaveBeenLastCalledWith(path, { method: "POST", body: { csv: "third CSV" } });
});

it("does not echo a rejected request's raw details", async () => {
  mount();
  enablePreview();
  await act(async () => { chooseFile(Promise.resolve("private fixture")); });
  api.http.mockRejectedValueOnce(new Error("request failure: private fixture"));
  fireEvent.click(check());
  await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Could not generate a preview"));
  expect(screen.getByRole("alert")).not.toHaveTextContent("private fixture");
  expect(screen.queryByRole("list", { name: "CSV preview rows" })).not.toBeInTheDocument();
});

it.each([
  [422, "A CSV with an exported id column and at least one row is required.", true],
  [400, "A CSV with an exported id column and at least one row is required.", false],
  [422, "A CSV with an exported id column and at least one row is required. Private fixture", false],
])("maps only the fixed missing exported id error (status %i)", async (status, detail, actionable) => {
  mount();
  enablePreview();
  expect(screen.getByText(/Include.*for each existing user/, { selector: "p" })).toHaveTextContent("Users > Export CSV");
  expect(screen.getByText(/Include.*for each existing user/, { selector: "p" })).toHaveTextContent("list only the groups you want to add");
  expect(screen.getByText(/Include.*for each existing user/, { selector: "p" })).toHaveTextContent("Rows with mismatching identifiers are skipped.");
  await act(async () => { chooseFile(Promise.resolve("new user fixture")); });
  api.http.mockRejectedValueOnce(new ApiError(status, detail));
  fireEvent.click(check());
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(actionable ? "Start with Users > Export CSV and keep the id column unchanged" : "Could not generate a preview");
  expect(alert).not.toHaveTextContent("Private fixture");
});

it.each([
  [422, "A CSV with an id, email, or username column and at least one row is required.", true],
  [400, "A CSV with an id, email, or username column and at least one row is required.", false],
  [422, "A CSV with an id, email, or username column and at least one row is required. Private fixture", false],
])("maps only the exact missing-identifier detail from the preview endpoint (status %i)", async (status, detail, actionable) => {
  mount();
  enablePreview();
  await act(async () => { chooseFile(Promise.resolve("first_name\nSynthetic fixture")); });
  expect(api.http).toHaveBeenCalledTimes(1);
  api.http.mockRejectedValueOnce(new ApiError(status, detail));
  fireEvent.click(check());
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(actionable ? "Include an id, email, or username column and at least one data row" : "Could not generate a preview");
  expect(alert).not.toHaveTextContent("Private fixture");
});
