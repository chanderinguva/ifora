import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { RecipeBuilder } from "@/components/recipe-editor/builder";

const api = vi.hoisted(() => ({ http: vi.fn() }));
vi.mock("next/navigation", async (original) => ({
  ...await original<typeof import("next/navigation")>(),
  useParams: () => ({ id: "7" }),
  usePathname: () => "/admin/recipes/7",
}));
vi.mock("@/lib/http", async (original) => ({ ...await original<typeof import("@/lib/http")>(), http: api.http }));
vi.mock("@/components/recipe-editor/studio", () => ({ Studio: () => null }));
vi.mock("@/components/recipe-editor/slack-message-test", () => ({ SlackMessageTest: () => null }));

let versions: () => Promise<{ items: { version: number; published_at: string }[] }>;
beforeEach(() => {
  api.http.mockReset().mockImplementation((path: string) => {
    if (path === "/admin/recipes/7") return Promise.resolve({
      id: 7, name: "Fixture recipe", owner: null, published_version: 2,
      draft: { trigger: { type: "manual" }, steps: [] },
      can_edit: false, can_manage: false,
    });
    if (path === "/admin/recipes/meta") return Promise.resolve({ triggers: [{ type: "manual" }] });
    if (path === "/admin/recipes/7/versions") return versions();
    return Promise.resolve({ Resources: [], items: [] });
  });
});

it("does not claim an unpublished recipe while version history is still loading", async () => {
  let finish!: (value: { items: [] }) => void;
  versions = () => new Promise((resolve) => { finish = resolve; });
  render(<RecipeBuilder />);
  expect(await screen.findByText("Loading versions…")).toHaveAttribute("role", "status");
  expect(screen.queryByText("Nothing published yet.")).not.toBeInTheDocument();
  await act(async () => { finish({ items: [] }); });
  expect(screen.getByText("Nothing published yet.")).toHaveAttribute("role", "status");
});

it("shows failed history, retries only the GET, and labels just the current published row", async () => {
  versions = vi.fn().mockRejectedValueOnce(new Error("Temporary failure")).mockResolvedValueOnce({
    items: [1, 2].map((version) => ({ version, published_at: "2026-01-01T00:00:00Z" })),
  });
  render(<RecipeBuilder />);
  expect(await screen.findByText("Couldn’t load versions.")).toHaveAttribute("role", "status");
  expect(screen.queryByText("Nothing published yet.")).not.toBeInTheDocument();
  api.http.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  const badge = await screen.findByText("Current published");
  expect(within(badge.closest("li")!).getByText(/^v2 ·/)).toBeInTheDocument();
  expect(screen.getAllByText("Current published")).toHaveLength(1);
  expect(screen.queryByRole("button", { name: /Restore version/ })).not.toBeInTheDocument();
  expect(api.http.mock.calls).toEqual([["/admin/recipes/7/versions"]]);
});
