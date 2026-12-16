import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ImportPanel } from "@/components/user-csv";

const api = vi.hoisted(() => ({ http: vi.fn() }));
vi.mock("@/lib/http", () => ({ http: api.http }));

beforeEach(() => {
  api.http.mockReset().mockResolvedValue({
    columns: [], ignored_on_import: [], max_rows: 500, email_configured: false,
    dry_run: true, total: 1, valid: 1, invalid: 0, created: 0, results: [], outcome: "staged",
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
