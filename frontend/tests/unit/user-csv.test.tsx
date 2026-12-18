import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { ImportPanel } from "@/components/user-csv";
import { ApiError } from "@/lib/http";

const api = vi.hoisted(() => ({ http: vi.fn() }));
vi.mock("@/lib/http", async (original) => ({ ...await original<typeof import("@/lib/http")>(), http: api.http }));

beforeEach(() => {
  api.http.mockReset().mockResolvedValue({
    columns: [], ignored_on_import: [], max_rows: 500, email_configured: true,
    dry_run: true, total: 1, valid: 1, invalid: 0, created: 0, results: [], outcome: "staged", plan_id: "current-preview",
  });
});

const selectFile = (name: string, read: Promise<string>) =>
  fireEvent.change(screen.getByLabelText("CSV file"), {
    target: { files: [{ name, text: () => read }] },
  });

function deferred() {
  let resolve!: (text: string) => void;
  let reject!: (error: Error) => void;
  const read = new Promise<string>((yes, no) => { resolve = yes; reject = no; });
  return { read, resolve, reject };
}

it("previews only the newest selected file, even when a previous read finishes later", async () => {
  render(<ImportPanel onClose={vi.fn()} onImported={vi.fn()} onError={vi.fn()} />);
  const slow = deferred();
  const latest = deferred();
  selectFile("slow.csv", slow.read);
  selectFile("latest.csv", latest.read);
  expect(screen.getByTestId("csv-check")).toBeDisabled();
  expect(screen.getByTestId("csv-import")).toBeDisabled();
  await act(async () => { latest.resolve("new contents"); });
  await act(async () => { slow.resolve("stale contents"); });
  fireEvent.click(screen.getByTestId("csv-check"));
  expect(await screen.findByTestId("csv-result")).toHaveTextContent("latest.csv");
  expect(api.http).toHaveBeenCalledWith("/admin/users/import", {
    method: "POST", body: { csv: "new contents", dry_run: true, send_invite: false },
  });
});

it("clears a previous preview and does not use its CSV after file read fails", async () => {
  render(<ImportPanel onClose={vi.fn()} onImported={vi.fn()} onError={vi.fn()} />);
  const good = deferred();
  selectFile("good.csv", good.read);
  await act(async () => { good.resolve("prior contents"); });
  fireEvent.click(screen.getByTestId("csv-check"));
  await screen.findByTestId("csv-result");

  const broken = deferred();
  selectFile("broken.csv", broken.read);
  expect(screen.queryByTestId("csv-result")).not.toBeInTheDocument();
  await act(async () => { broken.reject(new Error("private error")); });
  expect(screen.getByRole("alert")).toHaveTextContent("Could not read this CSV file");
  expect(screen.getByRole("alert")).not.toHaveTextContent("private error");
  expect(screen.getByTestId("csv-check")).toBeDisabled();
  expect(screen.getByTestId("csv-import")).toBeDisabled();
  expect(api.http).not.toHaveBeenCalledWith("/admin/users/import", expect.objectContaining({
    body: expect.objectContaining({ dry_run: false }),
  }));
});

it("sends the preview ID and requires a new check after the server reports it stale", async () => {
  const onImported = vi.fn();
  render(<ImportPanel onClose={vi.fn()} onImported={onImported} onError={vi.fn()} />);
  const file = deferred();
  selectFile("people.csv", file.read);
  await act(async () => { file.resolve("csv contents"); });
  fireEvent.click(screen.getByTestId("csv-check"));
  await screen.findByTestId("csv-result");

  api.http.mockRejectedValueOnce(new ApiError(409, "The import preview is out of date. Check the file again."));
  fireEvent.click(screen.getByTestId("csv-import"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Check the file again");
  expect(api.http).toHaveBeenCalledWith("/admin/users/import", {
    method: "POST", body: { csv: "csv contents", dry_run: false, send_invite: false, plan_id: "current-preview" },
  });
  expect(screen.getByTestId("csv-import")).toBeDisabled();
  expect(onImported).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId("csv-check"));
  expect(await screen.findByTestId("csv-result")).toBeInTheDocument();
  expect(screen.getByTestId("csv-import")).toBeEnabled();
});

it("requires a fresh preview when the invitation choice changes", async () => {
  render(<ImportPanel onClose={vi.fn()} onImported={vi.fn()} onError={vi.fn()} />);
  const file = deferred();
  selectFile("people.csv", file.read);
  await act(async () => { file.resolve("csv contents"); });
  fireEvent.click(screen.getByTestId("csv-check"));
  await screen.findByTestId("csv-result");
  fireEvent.click(screen.getByRole("checkbox", { name: /Email each new user/ }));
  expect(screen.queryByTestId("csv-result")).not.toBeInTheDocument();
  expect(screen.getByTestId("csv-import")).toBeDisabled();
  expect(api.http).not.toHaveBeenCalledWith("/admin/users/import", expect.objectContaining({
    body: expect.objectContaining({ dry_run: false }),
  }));
});

it.each([
  { valid: 2, invalid: 1, disabled: false },
  { valid: 0, invalid: 3, disabled: true },
])("shows eligibility and skips without implying users were created ($valid eligible)", async ({ valid, invalid, disabled }) => {
  render(<ImportPanel onClose={vi.fn()} onImported={vi.fn()} onError={vi.fn()} />);
  selectFile("people.csv", Promise.resolve("csv contents"));
  await act(async () => {});
  api.http.mockResolvedValueOnce({
    dry_run: true, total: 3, valid, invalid, created: 0, plan_id: "current-preview",
    results: [{ line: 2, name: "Example Row", ok: false, errors: ["Example problem"] }],
  });
  fireEvent.click(screen.getByTestId("csv-check"));
  const result = await screen.findByTestId("csv-result");
  expect(result).toHaveTextContent(`${valid} eligible in this preview`);
  expect(result).toHaveTextContent(`${invalid} to skip`);
  expect(result).toHaveTextContent("No users have been created yet");
  expect(result).toHaveTextContent("To include the rows listed below, fix them in the original CSV, choose the updated file, then select Check file again.");
  expect(result).toHaveTextContent("Example problem");
  expect(result).not.toHaveTextContent("To retry, put only");
  expect((screen.getByTestId("csv-import") as HTMLButtonElement).disabled).toBe(disabled);
});

it.each([1, 0])("reports the actual created count after import: %i", async (created) => {
  render(<ImportPanel onClose={vi.fn()} onImported={vi.fn()} onError={vi.fn()} />);
  selectFile("people.csv", Promise.resolve("csv contents"));
  await act(async () => {});
  fireEvent.click(screen.getByTestId("csv-check"));
  expect(await screen.findByTestId("csv-result")).not.toHaveTextContent("fix them in the original CSV");
  api.http.mockResolvedValueOnce({
    dry_run: false, total: 3, valid: 2, invalid: 1, created, outcome: "staged",
    results: [{ line: 2, name: "Example Row", ok: false, errors: ["Example problem"] }],
  });
  fireEvent.click(screen.getByTestId("csv-import"));
  expect(await screen.findByText(`${created} created`)).toBeInTheDocument();
  expect(screen.getByTestId("csv-result")).toHaveTextContent("1 with problems");
  const result = screen.getByTestId("csv-result");
  expect(result).toHaveTextContent("(staged)");
  expect(screen.getByTestId("csv-check")).toBeEnabled();
  expect(result).not.toHaveTextContent("fix them in the original CSV");
  if (created > 0) expect(result).toHaveTextContent("To retry, put only the rows listed below in a new CSV, fix their problems, then select Check file.");
  else expect(result).not.toHaveTextContent("To retry, put only");
  expect(screen.queryByText("No users have been created yet.")).not.toBeInTheDocument();
});

it("clears the file selection on full success but keeps the import receipt", async () => {
  const onImported = vi.fn();
  render(<ImportPanel onClose={vi.fn()} onImported={onImported} onError={vi.fn()} />);
  const picker = screen.getByLabelText("CSV file") as HTMLInputElement;
  const value = vi.spyOn(picker, "value", "set");
  selectFile("people.csv", Promise.resolve("csv contents"));
  await act(async () => {});
  fireEvent.click(screen.getByTestId("csv-check"));
  await screen.findByTestId("csv-result");
  api.http.mockResolvedValueOnce({
    dry_run: false, total: 1, valid: 1, invalid: 0, created: 1, outcome: "staged", results: [],
  });
  value.mockClear();
  fireEvent.click(screen.getByTestId("csv-import"));
  const receipt = await screen.findByText("1 created");
  expect(receipt.closest('[data-testid="csv-result"]')).toHaveTextContent("people.csv");
  expect(value).toHaveBeenCalledWith("");
  expect(picker.value).toBe("");
  expect(onImported).toHaveBeenCalledOnce();
  expect(screen.getByTestId("csv-check")).toBeDisabled();
  expect(screen.getByTestId("csv-import")).toBeDisabled();
  expect(api.http.mock.calls.filter(([, request]) => request?.body?.dry_run === false)).toHaveLength(1);

  selectFile("people.csv", Promise.resolve("new csv contents"));
  await act(async () => {});
  expect(screen.queryByTestId("csv-result")).not.toBeInTheDocument();
  expect(screen.getByTestId("csv-check")).toBeEnabled();
  expect(screen.getByTestId("csv-import")).toBeDisabled();
});

it("announces an asynchronous preview and the actual import result in the same live region", async () => {
  const user = userEvent.setup();
  const onImported = vi.fn();
  render(<ImportPanel onClose={vi.fn()} onImported={onImported} onError={vi.fn()} />);
  const status = screen.getByRole("status");
  expect(status).toHaveAttribute("aria-atomic", "true");
  expect(status).toBeEmptyDOMElement();

  await act(async () => { selectFile("private.csv", Promise.resolve("fixture CSV")); });
  const preview = {
    dry_run: true, total: 3, valid: 2, invalid: 1, created: 0, results: [],
    outcome: "staged", plan_id: "current-preview",
  };
  let resolvePreview!: (p: typeof preview) => void;
  api.http.mockReturnValueOnce(new Promise<typeof preview>((resolve) => { resolvePreview = resolve; }));
  screen.getByRole("button", { name: "Check file" }).focus();
  await user.keyboard("{Enter}");
  expect(status).toBeEmptyDOMElement();
  await act(async () => { resolvePreview(preview); });
  expect(screen.getByRole("status")).toBe(status);
  expect(status).toHaveTextContent("CSV preview ready. 2 eligible, 1 to skip. No users have been created yet.");
  expect(onImported).not.toHaveBeenCalled();

  api.http.mockResolvedValueOnce({ ...preview, dry_run: false, created: 1, invalid: 2 });
  screen.getByRole("button", { name: "Import 2 users" }).focus();
  await user.keyboard("{Enter}");
  expect(screen.getByRole("status")).toBe(status);
  expect(status).toHaveTextContent("CSV import result. 1 created, 2 with problems.");
  expect(status).not.toHaveTextContent("private.csv");
  expect(onImported).toHaveBeenCalledTimes(1);
  expect(api.http.mock.calls.map(([path, options]) => [path, options?.body?.dry_run])).toEqual([
    ["/admin/users/import-columns", undefined],
    ["/admin/users/import", true],
    ["/admin/users/import", false],
  ]);
});

it.each([false, true])("distinguishes existing users from other create-preview problems (mixed=%s)", async (mixed) => {
  render(<ImportPanel onClose={vi.fn()} onImported={vi.fn()} onError={vi.fn()} />);
  await act(async () => { selectFile("fixture.csv", Promise.resolve("fixture CSV")); });
  const row = { name: "Synthetic user", username: "", email: "", ok: false, created: false };
  api.http.mockResolvedValueOnce({
    dry_run: true, total: 2, valid: 0, invalid: 2, created: 0, outcome: "staged", plan_id: "fixture-plan",
    results: [
      { ...row, line: 2, errors: ["email: already in use (existing users are not changed by import)"] },
      { ...row, line: 3, errors: [mixed ? "username: repeated in this file" : "username: already in use (existing users are not changed by import)"] },
    ],
  });
  fireEvent.click(screen.getByTestId("csv-check"));
  const result = await screen.findByTestId("csv-result");
  expect(result).toHaveTextContent("Rows matching existing users are intentionally skipped");
  expect(result).toHaveTextContent("Users > Export CSV and select Preview existing-user updates");
  if (mixed) expect(result).toHaveTextContent("For the other rows with problems, fix them in the original CSV");
  else expect(result).not.toHaveTextContent("fix them in the original CSV");
  expect(screen.getByTestId("csv-import")).toBeDisabled();
});
