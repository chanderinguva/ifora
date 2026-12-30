import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import RequestAccess from "@/app/apps/request/page";

const api = vi.hoisted(() => ({ http: vi.fn() }));
vi.mock("@/lib/http", () => api);

const apps = [
  { id: 1, name: "Travel Planner", description: "Manage bookings", has_icon: false, pending: false, reason_required: true, durations: [7, 30] },
  { id: 2, name: "Field Notes", description: "Travel and incident notes", has_icon: false, pending: true, reason_required: false, durations: [] },
  { id: 3, name: "Billing", description: null, has_icon: false, pending: false, reason_required: false, durations: [] },
];
const history = [{
  id: 12, application_id: 1, application_name: "Travel Planner", reason: "Field visit",
  status: "denied", decision_note: null, created_at: "2026-12-16T12:00:00Z", decided_at: null,
  stage: 1, stages_total: 1, expires_at: null,
}];

beforeEach(() => {
  api.http.mockReset().mockImplementation(async (path: string) => ({
    items: path === "/me/access/catalog" ? apps : history,
  }));
});

it("combines literal trimmed search and current request status without reordering or writing", async () => {
  const user = userEvent.setup();
  render(<RequestAccess />);
  const search = await screen.findByRole("searchbox", { name: "Search apps" });
  const status = screen.getByRole("combobox", { name: "Request status" });
  await user.type(search, "  tRaVeL  ");
  const catalog = within(screen.getByTestId("catalog"));
  expect(catalog.getAllByRole("listitem").map((item) => item.dataset.testid)).toEqual(["catalog-1", "catalog-2"]);
  expect(screen.getByText("2 of 3 apps")).toBeInTheDocument();
  await user.selectOptions(status, "pending");
  expect(catalog.getAllByRole("listitem").map((item) => item.dataset.testid)).toEqual(["catalog-2"]);
  expect(screen.getByText("1 of 3 apps")).toBeInTheDocument();
  await user.selectOptions(status, "available");
  expect(catalog.getAllByRole("listitem").map((item) => item.dataset.testid)).toEqual(["catalog-1"]);
  expect(within(screen.getByTestId("my-requests")).getByText("Travel Planner")).toBeInTheDocument();
  fireEvent.change(search, { target: { value: "travel.*" } });
  expect(screen.getByText(/No apps match these filters/)).toBeInTheDocument();
  expect(screen.getByText("0 of 3 apps")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(search).toHaveValue("");
  expect(status).toHaveValue("all");
  expect(catalog.getAllByRole("listitem").map((item) => item.dataset.testid)).toEqual(["catalog-1", "catalog-2", "catalog-3"]);
  expect(api.http.mock.calls).toEqual([["/me/access/catalog"], ["/me/access/requests"]]);
});

it("preserves a request draft while filters temporarily hide its card", async () => {
  render(<RequestAccess />);
  fireEvent.click(await screen.findByRole("button", { name: "Request Travel Planner" }));
  fireEvent.change(screen.getByLabelText(/Why do you need it/), { target: { value: "Travel for onboarding" } });
  fireEvent.change(screen.getByLabelText("How long do you need it?"), { target: { value: "30" } });
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "billing" } });
  expect(screen.getByLabelText(/Why do you need it/)).not.toBeVisible();
  expect(screen.queryByRole("button", { name: "Request Travel Planner" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(screen.getByLabelText(/Why do you need it/)).toHaveValue("Travel for onboarding");
  expect(screen.getByLabelText("How long do you need it?")).toHaveValue("30");
});

it("reveals a hidden catalog card when requesting again without submitting", async () => {
  render(<RequestAccess />);
  const search = await screen.findByRole("searchbox");
  fireEvent.change(search, { target: { value: "billing" } });
  expect(screen.getByTestId("catalog-1")).not.toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Request again: Travel Planner" }));
  expect(search).toHaveValue("");
  expect(screen.getByLabelText(/Why do you need it/)).toHaveValue("Field visit");
  expect(api.http.mock.calls).toEqual([["/me/access/catalog"], ["/me/access/requests"]]);
});

it("keeps the visible re-request label in each app-specific name for denied and canceled history", async () => {
  api.http.mockImplementation(async (path: string) => ({
    items: path === "/me/access/catalog" ? apps : [
      ...history,
      { ...history[0], id: 13, application_id: 3, application_name: "Billing", status: "canceled" },
    ],
  }));
  render(<RequestAccess />);
  const denied = await screen.findByRole("button", { name: "Request again: Travel Planner" });
  const canceled = screen.getByRole("button", { name: "Request again: Billing" });
  expect(denied).toHaveTextContent("Request again");
  expect(canceled).toHaveTextContent("Request again");
  expect(api.http.mock.calls).toEqual([["/me/access/catalog"], ["/me/access/requests"]]);
  fireEvent.click(canceled);
  expect(screen.getByTestId("catalog-3")).toBeVisible();
  expect(screen.getByRole("button", { name: "Send request" })).toBeVisible();
  expect(api.http.mock.calls).toEqual([["/me/access/catalog"], ["/me/access/requests"]]);
});

it("distinguishes loading and an actually empty catalog from a filter miss", async () => {
  api.http.mockResolvedValue({ items: [] });
  render(<RequestAccess />);
  expect(screen.getByText("Loading apps…")).toBeInTheDocument();
  expect(await screen.findByText("There is nothing to request right now.")).toBeInTheDocument();
  expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
  expect(screen.queryByText(/No apps match/)).not.toBeInTheDocument();
});

it("shows the existing load error without presenting it as an empty catalog", async () => {
  api.http.mockRejectedValue(new Error("Could not load apps"));
  render(<RequestAccess />);
  expect(await screen.findByText("Could not load apps")).toBeInTheDocument();
  expect(screen.queryByText("Loading apps…")).not.toBeInTheDocument();
  expect(screen.queryByText(/No apps match|nothing to request/)).not.toBeInTheDocument();
});

it("does not refetch mounted app icons when hidden results return", async () => {
  api.http.mockImplementation(async (path: string) => ({
    items: path === "/me/access/catalog" ? apps.map((app) => ({ ...app, has_icon: true })) : history,
  }));
  const fetchIcon = vi.fn().mockResolvedValue({ ok: false });
  vi.stubGlobal("fetch", fetchIcon);
  render(<RequestAccess />);
  const search = await screen.findByRole("searchbox");
  expect(fetchIcon).toHaveBeenCalledTimes(3);
  expect(fetchIcon.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
    "/api/v1/me/access/catalog/1/icon",
    "/api/v1/me/access/catalog/2/icon",
    "/api/v1/me/access/catalog/3/icon",
  ]);
  fireEvent.change(search, { target: { value: "billing" } });
  expect(screen.getByTestId("catalog-1")).not.toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(screen.getByTestId("catalog-1")).toBeVisible();
  expect(fetchIcon).toHaveBeenCalledTimes(3);
  expect(api.http.mock.calls).toEqual([["/me/access/catalog"], ["/me/access/requests"]]);
});
