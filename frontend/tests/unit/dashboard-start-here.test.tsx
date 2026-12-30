import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MyApp } from "@/lib/applications";

const mocks = vi.hoisted(() => ({
  http: vi.fn(),
  current: { id: 101, is_admin: false, acting_as_user: false },
}));
vi.mock("@/lib/http", () => ({ http: mocks.http }));
vi.mock("@/components/auth-guard", () => ({ useCurrentUser: () => mocks.current }));

import UserHome from "@/app/dashboard/page";
import { AppTiles } from "@/components/app-tiles";
import { AppIcon } from "@/components/app-icon";

const user = { id: 101, first_name: "Ada", mfa_enabled: false, passkey_count: 0, groups: [{ id: 2, name: "Engineering" }] };
const alpha: MyApp = { id: 1, name: "Atlas", description: "Sample project workspace", sign_on_mode: "bookmark", launchable: true, has_icon: false };
const beta: MyApp = { id: 2, name: "Cedar", description: null, sign_on_mode: "oidc", launchable: false, has_icon: false };
const blank: MyApp = { ...alpha, id: 3, name: "  " }; // legacy valid string, not a malformed response
const pref = (favorite: boolean, section_id: number | null) => ({ favorite, section_id, position: 0, last_launched_at: null });
const overview = { sections: [], apps: {}, recent: [] };
const fullOverview = {
  sections: [{ id: 9, name: "Work", position: 0 }],
  apps: { "1": pref(true, null), "2": pref(false, 9) },
  recent: [1, 777], // a stale preference cannot add an app to the loaded list
};
const reads = () => mocks.http.mock.calls.map((call) => [call[0], call[1]?.method ?? "GET"]);
const newLink = () => within(screen.getByTestId("start-here")).getByRole("link", { name: "Request or track access" });
const status = () => within(screen.getByTestId("start-here")).getByRole("status");

function fixture({ profile = user as unknown, apps = { items: [alpha, beta] } as unknown, prefs = overview as unknown } = {}) {
  mocks.http.mockImplementation((path: string) => {
    const value = path === "/me/profile" ? profile
      : path === "/me/apps" ? apps
      : path === "/me/dashboard" ? prefs
      : path === "/me/dashboard/activity" ? { items: [] }
      : new Error(`Unexpected call ${path}`);
    return value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
  });
}
function assertShortcut() {
  expect(newLink()).toHaveAttribute("href", "/apps/request");
  expect(screen.getAllByRole("link", { name: "Request or track access" })).toHaveLength(1);
  expect(screen.queryByRole("link", { name: "Add apps" })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Request access to an app" })).not.toBeInTheDocument();
}
beforeEach(() => {
  mocks.http.mockReset();
  mocks.current = { id: 101, is_admin: false, acting_as_user: false };
  localStorage.clear();
  fixture();
});

describe("IFORA-85 dashboard Start here", () => {
  it("shows a stable next action using the existing user/profile, app and dashboard requests", async () => {
    const u = userEvent.setup();
    render(<UserHome />);
    expect(status()).toHaveTextContent("Checking which apps");
    assertShortcut();
    expect(await screen.findByRole("heading", { name: "Hello, Ada" })).toBeVisible();
    expect(await screen.findByRole("button", { name: "Open Atlas" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Cedar (no launch link)" })).toBeDisabled();
    expect(status()).toHaveTextContent("1 of 2 listed apps have a launch link");
    expect(screen.getByTestId("security-checklist")).toBeVisible();
    expect(screen.getByRole("link", { name: /Set up in Account settings/ })).toHaveAttribute("href", "/settings#security");
    expect(await screen.findByText("Nothing to show yet.")).toBeVisible();
    expect(screen.getByText("Engineering")).toBeVisible();
    expect(screen.queryByRole("link", { name: /Go to administration/ })).not.toBeInTheDocument();

    const expected = ["/me/profile", "/me/apps", "/me/dashboard", "/me/dashboard/activity"].sort();
    expect(reads().map(([path]) => path).sort()).toEqual(expected);
    const initialReads = reads();
    await u.click(screen.getByRole("button", { name: "Find an app" }));
    expect(screen.getByRole("textbox", { name: "Search my apps" })).toHaveFocus();
    expect(reads()).toEqual(initialReads);
    await u.type(screen.getByRole("textbox", { name: "Search my apps" }), "no-match");
    expect(screen.getByText(/No app matches/)).toBeVisible();
    expect(status()).toHaveTextContent("1 of 2 listed apps have a launch link");
    assertShortcut();
    await u.click(screen.getByRole("button", { name: "Find an app" }));
    expect(screen.getByRole("textbox", { name: "Search my apps" })).toHaveFocus();
    expect(screen.getByRole("textbox", { name: "Search my apps" })).toHaveValue("no-match");
    expect(reads()).toEqual(initialReads);
  });

  it("stays visible when every app is organized and does not use stale preference IDs", async () => {
    fixture({ prefs: fullOverview });
    render(<UserHome />);
    expect(await screen.findByTestId("favourites")).toBeVisible();
    expect(screen.getByTestId("section-9")).toBeVisible();
    expect(screen.getByTestId("recent-apps")).toBeVisible();
    expect(screen.queryByTestId("tile-777")).not.toBeInTheDocument();
    expect(status()).toHaveTextContent("1 of 2 listed apps have a launch link");
    assertShortcut();
  });

  it("keeps neutral grid tile initials decorative with their existing names", async () => {
    fixture({ prefs: fullOverview });
    render(<UserHome />);
    const atlas = await screen.findByRole("button", { name: "Open Atlas" });
    const cedar = screen.getByRole("button", { name: "Cedar (no launch link)" });
    const recent = screen.getByRole("button", { name: "Recent: Atlas" });
    for (const [button, letter, name] of [[atlas, "A", "Atlas"], [cedar, "C", "Cedar"]] as const) {
      const icon = button.querySelector("[data-initial]");
      expect(icon).toHaveAttribute("data-initial", letter);
      expect(icon).toHaveAttribute("aria-hidden", "true");
      expect(icon?.textContent).toBe("");
      expect(icon?.className).toContain("before:content-[attr(data-initial)]");
      expect(button.textContent?.trim()).toBe(name);
    }
    expect(atlas).toBeEnabled();
    expect(cedar).toBeDisabled();
    // The existing recent chip remains deliberately outside the grid-tile fix.
    expect(recent.querySelector("[data-initial]")).toBeNull();
    expect(within(recent).getByText("A")).toHaveAttribute("aria-hidden", "true");
    expect(reads().every(([, method]) => method === "GET")).toBe(true);
  });

  it("preserves the shared default fallback initial outside named app controls", () => {
    render(<AppIcon path="/example/icon" name="  Brick" hasIcon={false} />);
    const icon = screen.getByText("B");
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(icon).not.toHaveAttribute("data-initial");
  });

  it("uses a distinct empty result, without a disabled or hidden launch recommendation", async () => {
    fixture({ apps: { items: [] } });
    render(<UserHome />);
    expect(await screen.findByText(/No apps are currently listed/)).toBeVisible();
    assertShortcut();
    expect(screen.queryByRole("button", { name: "Find an app" })).not.toBeInTheDocument();
    expect(reads().filter(([path]) => path === "/me/apps")).toHaveLength(1);
  });

  it("does not tell an employee to launch a listed app without a launch link", async () => {
    fixture({ apps: { items: [beta] } });
    render(<UserHome />);
    expect(await screen.findByText(/none has a launch link/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Cedar (no launch link)" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Find an app" })).not.toBeInTheDocument();
    assertShortcut();
  });

  it("shows app-loading separately from a known empty list", async () => {
    let resolve!: (value: unknown) => void;
    fixture({ apps: new Promise((r) => { resolve = r; }) });
    render(<UserHome />);
    expect(await screen.findByRole("heading", { name: "Hello, Ada" })).toBeVisible();
    expect(status()).toHaveTextContent("Checking which apps");
    expect(screen.queryByText(/No apps are currently listed/)).not.toBeInTheDocument();
    assertShortcut();
    await act(async () => resolve({ items: [] }));
    expect(await screen.findByText(/No apps are currently listed/)).toBeVisible();
  });

  it.each([
    ["offline", new Error("offline")],
    ["null response", null],
    ["missing items", {}],
    ["non-array items", { items: "not-an-array" }],
    ["invalid item", { items: [alpha, null] }],
    ["truthy non-boolean launch", { items: [{ ...alpha, launchable: "false" }] }],
    ["duplicate app IDs", { items: [alpha, alpha] }],
    ["invalid icon boolean", { items: [{ ...alpha, has_icon: 1 }] }],
  ])("shows unavailable rather than empty or ready on app list %s", async (_name, apps) => {
    fixture({ apps });
    render(<UserHome />);
    expect(await screen.findByText(/couldn’t confirm which apps/)).toBeVisible();
    expect(screen.queryByText(/No apps are currently listed/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Find an app" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open Atlas" })).not.toBeInTheDocument();
    assertShortcut();
    expect(reads().filter(([path]) => path === "/me/apps")).toHaveLength(1);
    expect(reads().every(([, method]) => method === "GET")).toBe(true);
  });

  it.each([
    ["rejected", new Error("preferences unavailable")],
    ["malformed", { sections: null, apps: {}, recent: [] }],
  ])("does not mistake a preferences-only error (%s) for missing entitlement evidence", async (_name, prefs) => {
    fixture({ prefs });
    render(<UserHome />);
    expect(await screen.findByRole("button", { name: "Open Atlas" })).toBeVisible();
    expect(status()).toHaveTextContent("1 of 2 listed apps have a launch link");
    expect(screen.queryByText(/couldn’t confirm which apps/)).not.toBeInTheDocument();
    assertShortcut();
  });

  it("preserves legacy string app names rather than misclassifying the whole list", async () => {
    fixture({ apps: { items: [alpha, blank] } });
    render(<UserHome />);
    expect(await screen.findByRole("button", { name: "Open Atlas" })).toBeVisible();
    expect(status()).toHaveTextContent("2 of 2 listed apps have a launch link");
  });

  it.each([
    ["missing", null],
    ["offline", new Error("offline")],
    ["stale", { ...user, id: 999 }],
    ["malformed", { ...user, groups: { id: 10 } }],
  ])("keeps a usable route and avoids loading apps for a %s profile", async (_name, profile) => {
    fixture({ profile });
    render(<UserHome />);
    expect(await screen.findByText(/couldn’t confirm which apps/)).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Hello, Ada" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Find an app" })).not.toBeInTheDocument();
    assertShortcut();
    expect(reads()).toEqual([["/me/profile", "GET"]]);
  });

  it("does not continue displaying a former caller's workspace after identity changes", async () => {
    const { rerender } = render(<UserHome />);
    expect(await screen.findByRole("button", { name: "Open Atlas" })).toBeVisible();
    mocks.current = { ...mocks.current, id: 202 };
    rerender(<UserHome />);
    expect(status()).toHaveTextContent("couldn’t confirm which apps");
    expect(screen.queryByRole("button", { name: "Open Atlas" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Hello, Ada" })).not.toBeInTheDocument();
    assertShortcut();
    expect(reads().filter(([path]) => path === "/me/apps")).toHaveLength(1);
  });

  it.each([
    [true, false, true],
    [true, true, false],
    [false, false, false],
  ])("preserves personal administrator navigation boundaries (%s, acting-as-user %s)", async (is_admin, acting_as_user, shouldShow) => {
    mocks.current = { id: 101, is_admin, acting_as_user };
    render(<UserHome />);
    expect(await screen.findByRole("button", { name: "Open Atlas" })).toBeVisible();
    const adminLink = screen.queryByRole("link", { name: /Go to administration/ });
    if (shouldShow) expect(adminLink).toHaveAttribute("href", "/admin/dashboard");
    else expect(adminLink).not.toBeInTheDocument();
    assertShortcut();
  });

  it("keeps the existing explicit launch action unchanged", async () => {
    const u = userEvent.setup();
    const fake = { opener: null, location: { href: "" }, close: vi.fn() };
    const opened = vi.spyOn(window, "open").mockReturnValue(fake as unknown as Window);
    fixture();
    const oldMock = mocks.http.getMockImplementation()!;
    mocks.http.mockImplementation((path: string, opts?: { method: string }) =>
      path === "/me/apps/1/launch" && opts?.method === "POST" ? Promise.resolve({ url: "https://app.synthetic.invalid/" }) : oldMock(path, opts));
    render(<UserHome />);
    await u.click(await screen.findByRole("button", { name: "Find an app" }));
    expect(opened).not.toHaveBeenCalled();
    expect(reads().every(([, method]) => method === "GET")).toBe(true);
    await u.click(screen.getByRole("button", { name: "Open Atlas" }));
    expect(opened).toHaveBeenCalledExactlyOnceWith("about:blank", "_blank");
    expect(mocks.http).toHaveBeenCalledWith("/me/apps/1/launch", { method: "POST" });
    expect(fake.location.href).toBe("https://app.synthetic.invalid/");
    expect(reads().filter(([, method]) => method !== "GET")).toEqual([["/me/apps/1/launch", "POST"]]);
  });

  it("keeps the existing /apps Add apps tile and does not add a dashboard card on that route", async () => {
    render(<AppTiles />);
    expect(await screen.findByTestId("add-apps-tile")).toHaveAttribute("href", "/apps/request");
    expect(screen.queryByTestId("start-here")).not.toBeInTheDocument();
  });

  it("keeps the existing /apps empty-state link", async () => {
    fixture({ apps: { items: [] } });
    render(<AppTiles />);
    expect(await screen.findByTestId("no-apps")).toBeVisible();
    expect(screen.getByRole("link", { name: "Request access to an app" })).toHaveAttribute("href", "/apps/request");
    expect(screen.queryByTestId("start-here")).not.toBeInTheDocument();
  });
});
