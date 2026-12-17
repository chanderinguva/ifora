import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { AuthPolicyCard } from "@/components/auth-policy-card";

const api = vi.hoisted(() => ({ http: vi.fn(), simulator: vi.fn() }));
vi.mock("@/lib/http", () => ({ http: api.http }));
vi.mock("@/components/policy-simulator", () => ({
  PolicySimulator: (props: unknown) => { api.simulator(props); return null; },
}));

const saved = { configured: true, require_mfa: true, reauth_minutes: 42, allowed_zone_ids: [1], blocked_zone_ids: [2] };
const empty = { configured: false, require_mfa: false, reauth_minutes: null, allowed_zone_ids: [], blocked_zone_ids: [] };
const zones = { items: [{ id: 1, name: "Office" }] };
const summary = () => within(screen.getByRole("region", { name: "Saved app sign-in requirements" }));
const mfa = () => screen.getByTestId("policy-mfa");
const save = () => screen.getByRole("button", { name: "Save policy" });
const remove = () => screen.getByRole("button", { name: "Remove policy" });
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
let get: () => Promise<object>;
let names: () => Promise<object>;
let put: () => Promise<object>;
let del: () => Promise<undefined>;
beforeEach(() => {
  get = vi.fn().mockResolvedValue(saved);
  names = vi.fn().mockResolvedValue(zones);
  put = vi.fn().mockResolvedValue(saved);
  del = vi.fn().mockResolvedValue(undefined);
  api.simulator.mockReset();
  api.http.mockReset().mockImplementation((path: string, options?: { method?: string }) => {
    if (path === "/admin/network-zones") return names();
    if (path === "/admin/applications/8/policy") return Promise.resolve(empty);
    if (path !== "/admin/applications/7/policy") throw Error("Unexpected endpoint");
    if (options?.method === "PUT") return put();
    if (options?.method === "DELETE") return del();
    return get();
  });
});

it("shows saved freshness and blocking precedence, then resolves zone names without hiding missing zones", async () => {
  const pending = deferred<typeof zones>();
  names = () => pending.promise;
  render(<AuthPolicyCard appId={7} />);
  expect(await summary().findByText("Within 42 minutes")).toBeVisible();
  expect(summary().getByText("Zone #1 (name unavailable)")).toBeVisible();
  expect(summary().getByText("Zone #2 (name unavailable)")).toBeVisible();
  expect(summary().getByText(/Blocked networks take precedence/)).toBeVisible();
  await act(async () => { pending.resolve(zones); });
  expect(summary().getByText("Office")).toBeVisible();
  expect(summary().getByText("Zone #2 (name unavailable)")).toBeVisible();
});

it("keeps the saved state through edits and failed save, then uses the normalized PUT response", async () => {
  put = vi.fn().mockRejectedValueOnce(new Error("Could not save")).mockResolvedValueOnce({ ...saved, require_mfa: false, reauth_minutes: 15 });
  render(<AuthPolicyCard appId={7} />);
  fireEvent.click(await screen.findByTestId("policy-mfa"));
  expect(screen.getByText("Unsaved changes")).toBeVisible();
  expect(summary().getByText("Required by this app")).toBeVisible();
  expect(api.simulator.mock.lastCall?.[0]).toMatchObject({ dirty: true, draft: { require_mfa: false } });
  fireEvent.click(save());
  await screen.findByText("Could not save");
  expect(summary().getByText("Required by this app")).toBeVisible();
  expect(mfa()).not.toBeChecked();
  expect(api.http).toHaveBeenCalledWith("/admin/applications/7/policy", { method: "PUT", body: { require_mfa: false, reauth_minutes: 42, allowed_zone_ids: [1], blocked_zone_ids: [2] } });
  fireEvent.click(save());
  await summary().findByText("Within 15 minutes");
  expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument();
});

it("does not change the saved summary on failed removal, and confirms successful removal by GET", async () => {
  const pending = deferred<typeof empty>();
  get = vi.fn().mockResolvedValueOnce(saved).mockReturnValueOnce(pending.promise);
  del = vi.fn().mockRejectedValueOnce(new Error("Could not remove")).mockResolvedValueOnce(undefined);
  render(<AuthPolicyCard appId={7} />);
  await summary().findByText("Within 42 minutes");
  fireEvent.click(remove());
  await screen.findByText("Could not remove");
  expect(summary().getByText("Required by this app")).toBeVisible();
  fireEvent.click(remove());
  await summary().findByText("Checking saved requirements…");
  expect(summary().queryByText("Required by this app")).not.toBeInTheDocument();
  await act(async () => { pending.resolve(empty); });
  expect(summary().getByText(/No extra sign-in requirements.*Assignment is still required/)).toBeVisible();
});

it("shows unknown saved requirements if the post-removal GET fails", async () => {
  get = vi.fn().mockResolvedValueOnce(saved).mockRejectedValueOnce(new Error("Could not refresh"));
  render(<AuthPolicyCard appId={7} />);
  await summary().findByText("Within 42 minutes");
  fireEvent.click(remove());
  expect(await summary().findByText("Saved requirements could not be confirmed.")).toBeVisible();
  expect(summary().queryByText(/No extra sign-in requirements/)).not.toBeInTheDocument();
});

it("does not let an older same-app GET replace a newer confirmed save", async () => {
  const pending = deferred<typeof empty>();
  get = vi.fn().mockResolvedValueOnce(saved).mockReturnValueOnce(pending.promise);
  put = vi.fn().mockResolvedValueOnce({ ...saved, require_mfa: false, reauth_minutes: 15 });
  render(<AuthPolicyCard appId={7} />);
  await summary().findByText("Within 42 minutes");
  fireEvent.click(remove());
  await summary().findByText("Checking saved requirements…");
  fireEvent.click(mfa());
  fireEvent.click(save());
  await summary().findByText("Within 15 minutes");
  await act(async () => { pending.resolve(empty); });
  expect(summary().getByText("Within 15 minutes")).toBeVisible();
  expect(summary().queryByText(/No extra sign-in requirements/)).not.toBeInTheDocument();
});

it("never shows the old app's state on the new app, even when an old save responds late", async () => {
  const pending = deferred<typeof saved>();
  put = () => pending.promise;
  const { rerender } = render(<AuthPolicyCard appId={7} />);
  await summary().findByText("Within 42 minutes");
  fireEvent.click(mfa());
  fireEvent.click(save());
  rerender(<AuthPolicyCard appId={8} />);
  expect(summary().queryByText("Within 42 minutes")).not.toBeInTheDocument();
  await summary().findByText(/No extra sign-in requirements/);
  await act(async () => { pending.resolve(saved); });
  expect(summary().getByText(/No extra sign-in requirements/)).toBeVisible();
  expect(screen.queryByText("Policy saved")).not.toBeInTheDocument();
});

it("ignores a previous app's delayed initial GET", async () => {
  const pending = deferred<typeof saved>();
  get = () => pending.promise;
  const { rerender } = render(<AuthPolicyCard appId={7} />);
  expect(summary().getByText("Checking saved requirements…")).toBeVisible();
  rerender(<AuthPolicyCard appId={8} />);
  await summary().findByText(/No extra sign-in requirements/);
  await act(async () => { pending.resolve(saved); });
  expect(summary().getByText(/No extra sign-in requirements/)).toBeVisible();
  expect(summary().queryByText("Within 42 minutes")).not.toBeInTheDocument();
});

it("does not show stale saved requirements when an overlapping save succeeds and removal fails", async () => {
  const pendingSave = deferred<typeof saved>();
  const pendingRemove = deferred<undefined>();
  put = vi.fn().mockReturnValueOnce(pendingSave.promise).mockResolvedValueOnce({ ...saved, require_mfa: false, reauth_minutes: 15 });
  del = () => pendingRemove.promise;
  render(<AuthPolicyCard appId={7} />);
  await summary().findByText("Within 42 minutes");
  fireEvent.click(mfa());
  fireEvent.click(save());
  fireEvent.click(remove());
  expect(summary().getByText("Saved requirements could not be confirmed.")).toBeVisible();
  await act(async () => { pendingSave.resolve({ ...saved, require_mfa: false }); });
  await act(async () => { pendingRemove.reject(new Error("Could not remove")); });
  expect(summary().getByText("Saved requirements could not be confirmed.")).toBeVisible();
  expect(summary().queryByText("Within 42 minutes")).not.toBeInTheDocument();
  fireEvent.click(save());
  expect(await summary().findByText("Within 15 minutes")).toBeVisible();
});

it("does not show stale saved requirements when an overlapping removal succeeds and save fails", async () => {
  const pendingRemove = deferred<undefined>();
  const pendingSave = deferred<typeof saved>();
  del = () => pendingRemove.promise;
  put = () => pendingSave.promise;
  render(<AuthPolicyCard appId={7} />);
  await summary().findByText("Within 42 minutes");
  fireEvent.click(remove());
  fireEvent.click(mfa());
  fireEvent.click(save());
  await act(async () => { pendingSave.reject(new Error("Could not save")); });
  await act(async () => { pendingRemove.resolve(undefined); });
  expect(summary().getByText("Saved requirements could not be confirmed.")).toBeVisible();
  expect(summary().queryByText("Within 42 minutes")).not.toBeInTheDocument();
});

it("cannot reconfirm the summary with a refetch from an overlapping removal", async () => {
  const pendingSave = deferred<typeof saved>();
  const pendingRemove = deferred<undefined>();
  get = vi.fn().mockResolvedValueOnce(saved).mockResolvedValueOnce(empty);
  put = () => pendingSave.promise;
  del = () => pendingRemove.promise;
  render(<AuthPolicyCard appId={7} />);
  await summary().findByText("Within 42 minutes");
  fireEvent.click(mfa());
  fireEvent.click(save());
  fireEvent.click(remove());
  await act(async () => { pendingRemove.resolve(undefined); });
  expect(get).toHaveBeenCalledTimes(2);
  await act(async () => { pendingSave.resolve(saved); });
  expect(summary().getByText("Saved requirements could not be confirmed.")).toBeVisible();
  expect(summary().queryByText(/No extra sign-in requirements/)).not.toBeInTheDocument();
});
