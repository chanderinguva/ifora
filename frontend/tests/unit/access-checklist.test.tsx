import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import RequestAccess from "@/app/apps/request/page";

const mock = vi.hoisted(() => ({ http: vi.fn(), user: { id: 101 } }));
vi.mock("@/lib/http", () => ({ http: mock.http }));
vi.mock("@/components/auth-guard", () => ({ useCurrentUser: () => mock.user }));

const travel = { id: 1, name: "Travel Planner", description: "Manage bookings", has_icon: false, pending: false, reason_required: true, durations: [7, 30] };
const billing = { id: 2, name: "Billing", description: null, has_icon: false, pending: false, reason_required: false, durations: [90] };
const docs = { id: 3, name: "Project Docs", description: "Onboarding handbook", has_icon: false, pending: false, reason_required: false, durations: [] };
const notes = { id: 4, name: "Field Notes", description: null, has_icon: false, pending: true, reason_required: false, durations: [] };
const pending = { id: 100, application_id: 4, application_name: "Field Notes", reason: null, status: "pending", decision_note: null, created_at: "2026-12-30T10:00:00Z", decided_at: null, stage: 1, stages_total: 1, expires_at: null };
const GETS = [["/me/access/catalog"], ["/me/access/requests"]];
const panel = () => within(screen.getByTestId("access-checklist"));
const posts = () => mock.http.mock.calls.filter((c) => c[1]?.method === "POST");
const check = (name: string) => screen.getByRole("checkbox", { name: `Add to checklist: ${name}` });
let catalog: unknown[];
let history: unknown[];
let write: (path: string, options: unknown) => Promise<unknown>;
let readCatalog: () => Promise<unknown>;
let readHistory: () => Promise<unknown>;

beforeEach(() => {
  catalog = [travel, billing, docs, notes];
  history = [pending];
  mock.user = { id: 101 };
  write = async () => ({ id: 123 });
  readCatalog = async () => ({ items: catalog });
  readHistory = async () => ({ items: history });
  mock.http.mockReset().mockImplementation(async (path: string, options?: { method: string }) => {
    if (options?.method === "POST") return write(path, options);
    if (path === "/me/access/catalog") return readCatalog();
    if (path === "/me/access/requests") return readHistory();
    throw new Error(`Unexpected request ${path}`);
  });
});

async function ready() {
  await screen.findByRole("checkbox", { name: "Add to checklist: Travel Planner" });
}

it("plans only available rows, preserves chosen order across filters and never calls the API to plan", async () => {
  const user = userEvent.setup();
  render(<RequestAccess />);
  await ready();
  expect(screen.queryByRole("checkbox", { name: "Add to checklist: Field Notes" })).not.toBeInTheDocument();
  expect(panel().getByText("0 selected for review")).toBeInTheDocument();
  await user.click(check("Billing"));
  await user.click(check("Travel Planner"));
  await user.click(check("Project Docs"));
  expect(panel().getByText("3 selected for review")).toBeInTheDocument();
  expect(panel().getByText("Next: Billing")).toBeInTheDocument();
  expect(within(panel().getByRole("list", { name: "Apps selected for review" })).getAllByRole("listitem").map((row) => row.textContent)).toEqual(["BillingReviewRemove", "Travel PlannerReviewRemove", "Project DocsReviewRemove"]);
  await user.click(check("Billing"));
  await user.click(check("Billing"));
  expect(panel().getByText("3 selected for review")).toBeInTheDocument();
  await user.type(screen.getByRole("searchbox"), "not found");
  expect(screen.getByText(/No apps match these filters/)).toBeInTheDocument();
  await user.selectOptions(screen.getByRole("combobox", { name: "Request status" }), "pending");
  expect(panel().getByText("3 selected for review")).toBeInTheDocument();
  expect(within(screen.getByTestId("my-requests")).getByText("Field Notes")).toBeInTheDocument();
  await user.click(panel().getByRole("button", { name: "Remove Billing from checklist" }));
  expect(panel().getByText("2 selected for review")).toBeInTheDocument();
  expect(panel().getByText("Next: Travel Planner")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(check("Travel Planner")).toBeChecked();
  expect(check("Project Docs")).toBeChecked();
  expect(check("Billing")).not.toBeChecked();
  expect(mock.http.mock.calls).toEqual(GETS);
});

it("reveals a selected filtered-out app in the original form, focuses reason, preserves its draft and clears cross-app fields", async () => {
  render(<RequestAccess />);
  await ready();
  fireEvent.click(check("Travel Planner"));
  fireEvent.click(check("Billing"));
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "billing" } });
  fireEvent.click(panel().getByRole("button", { name: "Review next app" }));
  expect(screen.getByRole("searchbox")).toHaveValue("");
  const reason = screen.getByLabelText(/Why do you need it/);
  await waitFor(() => expect(reason).toHaveFocus());
  expect(reason).toBeRequired();
  expect(screen.getByLabelText("How long do you need it?")).toHaveValue("7");
  fireEvent.change(reason, { target: { value: "Field visit" } });
  fireEvent.change(screen.getByLabelText("How long do you need it?"), { target: { value: "30" } });
  fireEvent.click(panel().getByRole("button", { name: "Review request for Travel Planner" }));
  expect(reason).toHaveValue("Field visit");
  expect(screen.getByLabelText("How long do you need it?")).toHaveValue("30");
  fireEvent.click(panel().getByRole("button", { name: "Review request for Billing" }));
  expect(screen.getByLabelText(/Why do you need it/)).toHaveValue("");
  expect(screen.getByLabelText(/Why do you need it/)).not.toBeRequired();
  expect(screen.getByLabelText("How long do you need it?")).toHaveValue("90");
  fireEvent.click(panel().getByRole("button", { name: "Review request for Travel Planner" }));
  expect(screen.getByLabelText(/Why do you need it/)).toHaveValue("");
  expect(screen.getByLabelText("How long do you need it?")).toHaveValue("7");
  expect(mock.http.mock.calls).toEqual(GETS);
});

it("requires a separate valid explicit Send for each app, blocks duplicate in-flight submit and refreshes only existing reads", async () => {
  const user = userEvent.setup();
  let resolvePost!: (value: unknown) => void;
  write = async () => new Promise((resolve) => { resolvePost = resolve; });
  render(<RequestAccess />);
  await ready();
  await user.click(check("Travel Planner"));
  await user.click(check("Project Docs"));
  await user.click(panel().getByRole("button", { name: "Review next app" }));
  // Native required-reason validation still controls the explicit submit.
  await user.click(screen.getByRole("button", { name: "Send request" }));
  expect(posts()).toEqual([]);
  fireEvent.change(screen.getByLabelText(/Why do you need it/), { target: { value: "onboarding trip" } });
  fireEvent.change(screen.getByLabelText("How long do you need it?"), { target: { value: "30" } });
  const send = screen.getByRole("button", { name: "Send request" });
  // Repeated synthetic submit in one event burst must never create another POST.
  const form = send.closest("form")!;
  act(() => { fireEvent.submit(form); fireEvent.submit(form); });
  expect(posts()).toEqual([["/me/access/requests", { method: "POST", body: { application_id: 1, reason: "onboarding trip", duration_days: 30 } }]]);
  expect(send).toBeDisabled();
  expect(panel().getByRole("button", { name: "Review request for Project Docs" })).toBeDisabled();
  catalog = [{ ...travel, pending: true }, billing, docs, notes];
  history = [{ ...pending, id: 101, application_id: 1, application_name: "Travel Planner" }, pending];
  await act(async () => resolvePost({ id: 101 }));
  await waitFor(() => expect(panel().getByText("1 selected for review")).toBeInTheDocument());
  expect(within(screen.getByTestId("catalog-1")).getByText("Requested")).toBeInTheDocument();
  expect(within(screen.getByTestId("my-requests")).getByText("Travel Planner")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Send request" })).not.toBeInTheDocument();
  expect(panel().getByText("Next: Project Docs")).toBeInTheDocument();
  expect(mock.http.mock.calls).toEqual([...GETS, ...posts(), ...GETS]);
  await user.click(panel().getByRole("button", { name: "Review next app" }));
  expect(screen.getByLabelText(/Why do you need it/)).toHaveValue("");
  expect(screen.queryByLabelText("How long do you need it?")).not.toBeInTheDocument();
  expect(posts()).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: "Send request" }));
  expect(posts()).toHaveLength(2);
  expect(posts()[1]).toEqual(["/me/access/requests", { method: "POST", body: { application_id: 3, reason: "", duration_days: null } }]);
  await act(async () => resolvePost({ id: 102 }));
});

it("reconciles latest catalog after existing cancel refresh, removes pending and missing selections without implying a grant", async () => {
  render(<RequestAccess />);
  await ready();
  fireEvent.click(check("Travel Planner"));
  fireEvent.click(check("Billing"));
  fireEvent.click(check("Project Docs"));
  fireEvent.click(panel().getByRole("button", { name: "Review request for Travel Planner" }));
  catalog = [{ ...travel, pending: true }, docs, { ...notes, pending: false }];
  history = [{ ...pending, status: "canceled" }];
  fireEvent.click(screen.getByRole("button", { name: "Cancel request for Field Notes" }));
  await waitFor(() => expect(panel().getByText("1 selected for review")).toBeInTheDocument());
  expect(panel().getByText(/1 app is now requested \(pending\)/)).toBeInTheDocument();
  expect(panel().getByText(/1 app is no longer listed/)).toHaveTextContent("This does not indicate an approval or denial.");
  expect(panel().getByText("Next: Project Docs")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Send request" })).not.toBeInTheDocument();
  expect(screen.queryByRole("checkbox", { name: "Add to checklist: Travel Planner" })).not.toBeInTheDocument();
  expect(screen.queryByRole("checkbox", { name: "Add to checklist: Billing" })).not.toBeInTheDocument();
  expect(posts()).toEqual([["/me/access/requests/100/cancel", { method: "POST" }]]);
});

it.each(["Forbidden", "You already have a pending request for this application", "Network request failed"])("keeps same-app draft and error after rejected explicit POST (%s), no automatic retry", async (error) => {
  write = async () => { throw new Error(error); };
  render(<RequestAccess />);
  await ready();
  fireEvent.click(check("Travel Planner"));
  fireEvent.click(panel().getByRole("button", { name: "Review next app" }));
  fireEvent.change(screen.getByLabelText(/Why do you need it/), { target: { value: "onboarding trip" } });
  fireEvent.change(screen.getByLabelText("How long do you need it?"), { target: { value: "30" } });
  fireEvent.click(screen.getByRole("button", { name: "Send request" }));
  expect(await screen.findByText(error)).toBeInTheDocument();
  expect(screen.getByLabelText(/Why do you need it/)).toHaveValue("onboarding trip");
  expect(screen.getByLabelText("How long do you need it?")).toHaveValue("30");
  expect(panel().getByText("1 selected for review")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Send request" })).toBeEnabled();
  expect(mock.http.mock.calls).toEqual([...GETS, ...posts()]);
  expect(posts()).toHaveLength(1);
});

it.each([
  { label: "duplicate ID", rows: [travel, { ...billing, id: travel.id }] },
  { label: "unknown pending", rows: [{ ...travel, pending: undefined }] },
  { label: "invalid duration", rows: [{ ...travel, durations: [0] }] },
  { label: "invalid ID", rows: [{ ...travel, id: "1" }] },
  { label: "null row", rows: [null] },
])("fails closed for malformed catalog ($label)", async ({ rows }) => {
  catalog = rows;
  render(<RequestAccess />);
  expect(await screen.findByText("Could not load a valid access catalog")).toBeInTheDocument();
  expect(panel().getByText(/Checklist unavailable/)).toBeInTheDocument();
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  expect(screen.queryByText("There is nothing to request right now.")).not.toBeInTheDocument();
  expect(posts()).toEqual([]);
});

it("distinguishes loading, valid no available apps and failed catalog refresh", async () => {
  render(<RequestAccess />);
  expect(panel().getByText("Checklist paused while apps load.")).toBeInTheDocument();
  await ready();
  fireEvent.click(check("Travel Planner"));
  fireEvent.click(panel().getByRole("button", { name: "Review next app" }));
  readCatalog = async () => { throw new Error("Catalog unavailable"); };
  fireEvent.click(screen.getByRole("button", { name: "Cancel request for Field Notes" }));
  expect(await screen.findByText("Catalog unavailable")).toBeInTheDocument();
  expect(panel().getByText(/Checklist unavailable/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Send request" })).not.toBeInTheDocument();
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  expect(screen.getByText(/Showing last loaded request history/)).toBeInTheDocument();
  expect(posts()).toEqual([["/me/access/requests/100/cancel", { method: "POST" }]]);
});

it("shows no available apps rather than treating a valid pending-only catalog as a failure", async () => {
  catalog = [notes];
  render(<RequestAccess />);
  expect(await screen.findByText("No available apps to add to your checklist right now.")).toBeInTheDocument();
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  expect(screen.queryByText(/Checklist unavailable/)).not.toBeInTheDocument();
});

it("fails closed rather than treating malformed history or a malformed post-refresh as usable data", async () => {
  render(<RequestAccess />);
  await ready();
  fireEvent.click(check("Travel Planner"));
  history = [null];
  fireEvent.click(screen.getByRole("button", { name: "Cancel request for Field Notes" }));
  expect(await screen.findByText("Could not load a valid access catalog")).toBeInTheDocument();
  expect(panel().getByText(/Checklist unavailable/)).toBeInTheDocument();
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
});

it("discards plans, drafts and retired caller callbacks on caller switch or page unmount", async () => {
  const view = render(<RequestAccess />);
  await ready();
  fireEvent.click(check("Travel Planner"));
  fireEvent.click(panel().getByRole("button", { name: "Review next app" }));
  fireEvent.change(screen.getByLabelText(/Why do you need it/), { target: { value: "private first caller" } });
  let resolvePost!: (value: unknown) => void;
  write = async () => new Promise((resolve) => { resolvePost = resolve; });
  fireEvent.click(screen.getByRole("button", { name: "Send request" }));
  expect(posts()).toHaveLength(1);
  mock.user = { id: 202 };
  catalog = [travel, { ...billing, name: "New caller billing" }];
  history = [];
  view.rerender(<RequestAccess />);
  await ready();
  expect(panel().getByText("0 selected for review")).toBeInTheDocument();
  expect(check("Travel Planner")).not.toBeChecked();
  expect(screen.queryByLabelText(/Why do you need it/)).not.toBeInTheDocument();
  const calls = mock.http.mock.calls.length;
  await act(async () => resolvePost({ id: 123 }));
  expect(mock.http.mock.calls).toHaveLength(calls);
  expect(panel().getByText("0 selected for review")).toBeInTheDocument();
  fireEvent.click(check("Travel Planner"));
  expect(panel().getByText("1 selected for review")).toBeInTheDocument();
  view.unmount();
  render(<RequestAccess />);
  await ready();
  expect(panel().getByText("0 selected for review")).toBeInTheDocument();
});

it("guards contradictory available catalog after a successful submission until authoritative status is observed", async () => {
  render(<RequestAccess />);
  await ready();
  fireEvent.click(check("Travel Planner"));
  fireEvent.click(panel().getByRole("button", { name: "Review next app" }));
  fireEvent.change(screen.getByLabelText(/Why do you need it/), { target: { value: "Trip" } });
  // Successful POST returns a request ID, but the refresh still lists the app as available.
  fireEvent.click(screen.getByRole("button", { name: "Send request" }));
  expect(await screen.findByText(/request was sent but current catalog status is unconfirmed/)).toBeInTheDocument();
  expect(panel().getByText("0 selected for review")).toBeInTheDocument();
  expect(within(screen.getByTestId("catalog-1")).getByText("Sent · status unconfirmed")).toBeInTheDocument();
  expect(screen.queryByRole("checkbox", { name: "Add to checklist: Travel Planner" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Request Travel Planner$/ })).not.toBeInTheDocument();
  // Existing cancellation triggers a fresh valid catalog/history response. An exact
  // closed matching request plus current availability permits explicit review again.
  history = [{ ...pending, id: 123, application_id: 1, application_name: "Travel Planner", status: "denied" }, { ...pending, status: "canceled" }];
  fireEvent.click(screen.getByRole("button", { name: "Cancel request for Field Notes" }));
  await ready();
  expect(check("Travel Planner")).not.toBeChecked();
  expect(screen.queryByText(/request was sent but current catalog status is unconfirmed/)).not.toBeInTheDocument();
  expect(posts()).toHaveLength(2);
});

it("distinguishes successful submission followed by refresh failure from a failed submission", async () => {
  render(<RequestAccess />);
  await ready();
  fireEvent.click(check("Travel Planner"));
  fireEvent.click(panel().getByRole("button", { name: "Review next app" }));
  fireEvent.change(screen.getByLabelText(/Why do you need it/), { target: { value: "Trip" } });
  readCatalog = async () => { throw new Error("Catalog unavailable"); };
  fireEvent.click(screen.getByRole("button", { name: "Send request" }));
  expect(await screen.findByText(/Request for Travel Planner was sent, but current catalog and request history could not be refreshed/)).toBeInTheDocument();
  expect(panel().getByText(/Checklist unavailable/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Send request" })).not.toBeInTheDocument();
  expect(posts()).toHaveLength(1);
  expect(mock.http.mock.calls).toEqual([...GETS, ...posts(), ...GETS]);
});
