import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { GroupMemberPicker } from "@/components/group-member-picker";

const api = vi.hoisted(() => ({ http: vi.fn() }));
vi.mock("@/lib/http", async (original) => ({ ...await original<typeof import("@/lib/http")>(), http: api.http }));
const user = (id: number, status: string, first_name: string) => ({ id, status, first_name, last_name: "Fixture", email: `${id}@example.com` });
const data = (status: string, totalResults = 1, startIndex = 1) => ({ Resources: [user(status === "active" ? 1 : 500, status, status)], totalResults, startIndex, itemsPerPage: 1 });
const select = () => screen.getByRole("combobox", { name: "User to add" });
const add = () => screen.getByRole("button", { name: "Add" });
const status = (name: string) => screen.getByRole("button", { name });

beforeEach(() => api.http.mockReset());

it("defaults to Active, hides Staged unless explicitly eligible, and searches on the server before pagination", async () => {
  api.http.mockResolvedValue(data("active"));
  render(<GroupMemberPicker memberIds={new Set()} onAdd={vi.fn()} />);
  expect(screen.queryByRole("button", { name: "Staged" })).not.toBeInTheDocument();
  await screen.findByRole("option", { name: /active Fixture/ });
  expect(api.http).toHaveBeenCalledWith("/admin/users?status=active&count=25&startIndex=1");
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "  person+test@example.com " } });
  expect(add()).toBeDisabled();
  await waitFor(() => expect(api.http).toHaveBeenLastCalledWith("/admin/users?status=active&q=person%2Btest%40example.com&count=25&startIndex=1"));
});

it("excludes existing members, finds a staged row past the first 100, and calls Add only on explicit activation", async () => {
  api.http.mockImplementation((path: string) => {
    const args = new URL(path, "http://localhost").searchParams;
    if (args.get("status") === "active") return Promise.resolve(data("active"));
    if (args.get("q") === "new") return Promise.resolve({ ...data("staged"), Resources: [user(501, "staged", "Existing"), user(500, "staged", "Shown"), user(600, "active", "Wrong status")] });
    const startIndex = Number(args.get("startIndex"));
    return Promise.resolve({ ...data("staged", 110, startIndex), Resources: [user(startIndex, "staged", `Fixture ${startIndex}`)] });
  });
  const onAdd = vi.fn().mockResolvedValue(undefined);
  render(<GroupMemberPicker stagedAllowed memberIds={new Set([501])} onAdd={onAdd} />);
  expect(status("Active")).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(status("Staged"));
  for (const startIndex of [1, 26, 51, 76, 101]) {
    await screen.findByRole("option", { name: new RegExp(`Fixture ${startIndex} Fixture`) });
    if (startIndex < 101) fireEvent.click(status("Next page"));
  }
  expect(api.http).toHaveBeenCalledWith("/admin/users?status=staged&count=25&startIndex=101");
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "new" } });
  await screen.findByRole("option", { name: /Shown Fixture/ });
  expect(screen.queryByRole("option", { name: /Existing Fixture|Wrong status/ })).not.toBeInTheDocument();
  fireEvent.change(select(), { target: { value: "500" } });
  expect(onAdd).not.toHaveBeenCalled();
  fireEvent.click(add());
  await waitFor(() => expect(add()).toBeDisabled());
  expect(onAdd).toHaveBeenCalledExactlyOnceWith(500);
});

it("ignores a late result for the previous status and offers a read-only retry after failure", async () => {
  let late!: (value: ReturnType<typeof data>) => void;
  api.http.mockImplementationOnce(() => new Promise((resolve) => { late = resolve; })).mockRejectedValueOnce(new Error("fixture private detail")).mockResolvedValueOnce(data("staged"));
  const onAdd = vi.fn();
  render(<GroupMemberPicker stagedAllowed memberIds={new Set()} onAdd={onAdd} />);
  await waitFor(() => expect(api.http).toHaveBeenCalledTimes(1));
  fireEvent.click(status("Staged"));
  await screen.findByText("Could not load users.");
  await act(async () => late(data("active")));
  expect(screen.queryByRole("option", { name: /active Fixture/ })).not.toBeInTheDocument();
  expect(screen.queryByText(/fixture private detail/)).not.toBeInTheDocument();
  expect(add()).toBeDisabled();
  fireEvent.click(status("Retry search"));
  await screen.findByRole("option", { name: /staged Fixture/ });
  expect(onAdd).not.toHaveBeenCalled();
});
