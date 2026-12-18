import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { GroupMemberPicker } from "@/components/group-member-picker";
import GroupDetail from "@/app/admin/groups/[id]/page";
import { ApiError } from "@/lib/http";

const api = vi.hoisted(() => ({ http: vi.fn() }));
vi.mock("@/lib/http", async (original) => ({ ...await original<typeof import("@/lib/http")>(), http: api.http }));
const user = (id: number, status: string, first_name: string) => ({ id, status, first_name, last_name: "Fixture", email: `${id}@example.com` });
const data = (status: string, totalResults = 1, startIndex = 1) => ({ Resources: [user(status === "active" ? 1 : 500, status, status)], totalResults, startIndex, itemsPerPage: 1 });
const select = () => screen.getByRole("combobox", { name: "User to add" });
const add = () => screen.getByRole("button", { name: "Add" });
const status = (name: string) => screen.getByRole("button", { name });

beforeEach(() => { api.http.mockReset(); });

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
  expect(onAdd).toHaveBeenCalledExactlyOnceWith(500, "staged");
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

vi.mock("next/navigation", () => ({ useParams: () => ({ id: "12" }), useRouter: () => ({ replace: vi.fn() }) }));

const fixtureGroup = { id: 12, name: "Fixture Group", type: "team", is_system_group: false, members: [] };
const memberPath = "/admin/groups/12/members";
function groupApi(eligibility: boolean | undefined, stale?: 403 | 409) {
  let reads = 0;
  api.http.mockImplementation(async (path: string, opts?: { method: string }) => {
    if (path === "/admin/groups/12") {
      reads++;
      return { ...fixtureGroup, staged_member_picker_eligible: reads > 1 && stale ? false : eligibility };
    }
    if (path === memberPath) {
      if (stale) throw new ApiError(stale, "fixture internal error");
      return { ...fixtureGroup, staged_member_picker_eligible: eligibility, members: [user(500, "staged", "Added")] };
    }
    if (path.startsWith("/admin/users?")) return data(path.includes("status=staged") ? "staged" : "active");
    if (path.endsWith("/standards")) return { types: [] };
    if (path === "/admin/roles") return { items: [] };
    if (path.startsWith("/admin/roles/groups/")) return { roles: [] };
    throw Error(`Unexpected fixture request: ${path} ${opts?.method}`);
  });
}
const writes = () => api.http.mock.calls.filter(([path]) => path === memberPath);

it("uses Active by default and leaves the existing Active Add request body unchanged when capability is missing", async () => {
  groupApi(undefined);
  render(<GroupDetail />);
  await screen.findByRole("option", { name: /active Fixture/ });
  expect(screen.getByText("Members (0)")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Staged" })).not.toBeInTheDocument();
  fireEvent.change(select(), { target: { value: "1" } });
  expect(writes()).toEqual([]);
  fireEvent.click(add());
  await screen.findByText("Member added");
  expect(writes()).toEqual([[memberPath, { method: "POST", body: { user_id: 1 } }]]);
});

it("adds a staged user from Members only after explicit Add, using the existing guarded POST", async () => {
  groupApi(true);
  render(<GroupDetail />);
  fireEvent.click(await screen.findByRole("button", { name: "Staged" }));
  await screen.findByRole("option", { name: /staged Fixture/ });
  expect(screen.getByText(/does not activate the account or send an invitation/)).toBeVisible();
  fireEvent.change(select(), { target: { value: "500" } });
  expect(writes()).toEqual([]);
  fireEvent.click(add());
  await screen.findByText("Member added");
  expect(screen.getByText("Members (1)")).toBeVisible();
  expect(writes()).toEqual([[memberPath, { method: "POST", body: { user_id: 500, staged_picker: true } }]]);
  expect(screen.queryByRole("option", { name: /staged Fixture/ })).not.toBeInTheDocument();
});

it.each([403, 409] as const)("clears stale Staged choices and reloads eligibility without retry or fallback on %i", async (code) => {
  groupApi(true, code);
  render(<GroupDetail />);
  fireEvent.click(await screen.findByRole("button", { name: "Staged" }));
  await screen.findByRole("option", { name: /staged Fixture/ });
  fireEvent.change(select(), { target: { value: "500" } });
  fireEvent.click(add());
  await screen.findByText(/The staged user was not added/);
  expect(screen.queryByText(/fixture internal error/)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Staged" })).not.toBeInTheDocument();
  expect(add()).toBeDisabled();
  expect(api.http.mock.calls.filter(([path]) => path === "/admin/groups/12")).toHaveLength(2);
  expect(writes()).toEqual([[memberPath, { method: "POST", body: { user_id: 500, staged_picker: true } }]]);
});
