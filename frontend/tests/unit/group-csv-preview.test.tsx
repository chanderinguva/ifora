import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import GroupDetail from "@/app/admin/groups/[id]/page";
import { ApiError } from "@/lib/http";

const api = vi.hoisted(() => ({ http: vi.fn(), groupId: "12", flag: undefined as boolean | undefined }));
vi.mock("@/lib/http", async (importOriginal) => ({ ...await importOriginal<typeof import("@/lib/http")>(), http: api.http }));
vi.mock("next/navigation", () => ({ useParams: () => ({ id: api.groupId }), useRouter: () => ({ replace() {} }) }));
const csv = "email\nsynthetic@example.com";
const preview = (id = "12") => `/admin/groups/${id}/members/import-preview`;
const response = { total: 3, results: [
  { line: 2, status: "eligible", email: "hidden@example.com" },
  { line: 3, status: "already_member" },
  { line: 7, status: "unavailable", errors: ["hidden error"] },
] };
const open = () => screen.findByRole("button", { name: "Preview group CSV" });
const check = () => screen.getByRole("button", { name: "Check group CSV" });
const close = () => screen.getByRole("button", { name: "Close group CSV preview" });
const calls = () => api.http.mock.calls.filter(([path]) => path.endsWith("/members/import-preview"));
let onPreview: () => Promise<unknown>;

beforeEach(() => {
  api.groupId = "12";
  api.flag = true;
  onPreview = async () => response;
  api.http.mockReset().mockImplementation(async (path: string) => {
    if (path.endsWith("/members/import-preview")) return onPreview();
    if (path === `/admin/groups/${api.groupId}`) return { id: Number(api.groupId), name: "Fixture group", type: "team", is_system_group: false, members: [], member_csv_preview_eligible: api.flag };
    if (path.endsWith("/members")) {
      api.flag = false;
      return { id: Number(api.groupId), name: "Fixture group", type: "team", is_system_group: false, members: [] };
    }
    if (path.startsWith("/admin/users")) return { Resources: [{ id: 9, status: "active", first_name: "Active", last_name: "Fixture", email: "active@example.com" }], totalResults: 1 };
    if (path.endsWith("/standards")) return { types: [] };
    if (path === "/admin/roles") return { items: [] };
    if (path.startsWith("/admin/roles/groups/")) return { roles: [] };
    throw Error("unexpected endpoint");
  });
});

function choose(value = csv) {
  fireEvent.change(screen.getByLabelText("Group CSV file"), { target: { files: [{ size: value.length, text: async () => value }] } });
}

it.each([undefined, false])("does not reveal a picker without literal server permission (%s)", async (flag) => {
  api.flag = flag;
  render(<GroupDetail />);
  await screen.findByText("Members (0)");
  expect(screen.queryByRole("button", { name: "Preview group CSV" })).not.toBeInTheDocument();
  expect(calls()).toEqual([]);
});

it("previews only via explicit check and exposes row numbers, statuses and counts only", async () => {
  render(<GroupDetail />);
  fireEvent.click(await open());
  choose();
  expect(calls()).toEqual([]);
  expect(screen.getByRole("button", { name: "Add", exact: true })).toBeVisible();
  fireEvent.click(check());
  await screen.findByText("Checked 3 rows. No membership changes made.");
  const table = screen.getByRole("table", { name: "Group CSV results by row" });
  expect(within(table).getByRole("row", { name: "2 Eligible to add" })).toBeVisible();
  expect(within(table).getByRole("row", { name: "3 Already a member" })).toBeVisible();
  expect(within(table).getByRole("row", { name: "7 Needs attention" })).toBeVisible();
  expect(screen.queryByText(/hidden@example.com|hidden error|synthetic@example.com/)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /apply/i })).not.toBeInTheDocument();
  expect(calls()).toEqual([[preview(), { method: "POST", body: { csv } }]]);
  fireEvent.click(close());
  expect(await open()).toHaveFocus();
  fireEvent.click(await open());
  expect(check()).toBeDisabled();
  expect(screen.queryByText(/Checked 3 rows/)).not.toBeInTheDocument();
});

it("ignores an old response after changing file, closing, or navigating to another group", async () => {
  const { rerender } = render(<GroupDetail />);
  const start = async () => {
    let release!: (value: unknown) => void;
    onPreview = () => new Promise((resolve) => { release = resolve; });
    choose();
    fireEvent.click(check());
    await screen.findByText("Checking group CSV…");
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    return release;
  };
  fireEvent.click(await open());
  const old = await start();
  choose("id\n11");
  await act(async () => old(response));
  expect(screen.queryByText(/Checked 3 rows/)).not.toBeInTheDocument();
  const afterClose = await start();
  fireEvent.click(close());
  await act(async () => afterClose(response));
  fireEvent.click(await open());
  expect(check()).toBeDisabled();
  const afterNav = await start();
  api.groupId = "17";
  rerender(<GroupDetail />);
  await open();
  await act(async () => afterNav(response));
  expect(screen.queryByText(/Checked 3 rows/)).not.toBeInTheDocument();
  expect(calls().every(([path]) => path === preview())).toBe(true);
});

it.each([403, 404, 422, 500])("shows safe copy for server %i without exposing raw values", async (code) => {
  onPreview = async () => { throw new ApiError(code, "fixture raw sensitive detail"); };
  render(<GroupDetail />);
  fireEvent.click(await open());
  choose();
  fireEvent.click(check());
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(screen.queryByText("fixture raw sensitive detail")).not.toBeInTheDocument();
  expect(screen.queryByRole("table", { name: "Group CSV results by row" })).not.toBeInTheDocument();
  if ([403, 404].includes(code)) expect(check()).toBeDisabled();
});

it("discards a result when group membership changes, and reads eligibility again without changing the manual Add contract", async () => {
  render(<GroupDetail />);
  fireEvent.click(await open());
  choose();
  fireEvent.click(check());
  await screen.findByText("Checked 3 rows. No membership changes made.");
  await within(screen.getByRole("combobox", { name: "User to add" })).findByRole("option", { name: /Active Fixture/ });
  fireEvent.change(screen.getByRole("combobox", { name: "User to add" }), { target: { value: "9" } });
  fireEvent.click(screen.getByRole("button", { name: "Add", exact: true }));
  await screen.findByText("Member added");
  expect(screen.queryByText(/Checked 3 rows/)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Preview group CSV" })).not.toBeInTheDocument();
  expect(api.http.mock.calls.filter(([path]) => path === "/admin/groups/12")).toHaveLength(2);
  expect(api.http).toHaveBeenCalledWith("/admin/groups/12/members", { method: "POST", body: { user_id: 9 } });
});
