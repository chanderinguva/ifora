import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import Developers from "@/app/admin/developers/page";
import { operations, postmanCollection, snippets } from "@/lib/openapi";
import spec from "../../public/developer-api/v1/openapi.json";

const discovery = ["/.well-known/openid-configuration", "/oauth/jwks", "/saml/metadata"];
const scim = ["ServiceProviderConfig", "ResourceTypes", "Schemas", "Users", "Groups"].map((name) => "/scim/v2/" + name);
afterEach(() => { window.history.replaceState(null, "", "/"); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("publishes only the reviewed GET operations with explicit auth", () => {
  expect(Object.keys(spec.paths)).toEqual([...discovery, ...scim]);
  for (const item of Object.values(spec.paths)) expect(Object.keys(item)).toEqual(["get"]);
  const ops = operations(spec);
  for (const op of ops) {
    const isScim = scim.includes(op.path);
    expect(op.scimBearer).toBe(isScim);
    const sample = JSON.stringify(snippets(op, "https://ifora.example"));
    expect(sample.includes("IFORA_SCIM_TOKEN")).toBe(isScim);
    expect(sample).not.toMatch(/IFORA_API_TOKEN|cookies.txt|\/api\/v1\/login/);
  }
  expect(snippets(ops.find((op) => op.path === "/saml/metadata")!, "https://ifora.example").javascript).toContain("res.text()");
  const serialized = JSON.stringify(spec);
  expect(serialized).not.toMatch(/\$ref|\/admin\/|\/api\/v1\/login|https?:\/\/|localhost|idf_api_/);
  const collection = postmanCollection(spec, ops) as {
    variable: { value: string }[];
    item: { item: { request: { method: string; auth: { type: string }; url: { raw: string } } }[] }[];
  };
  expect(collection.variable.every((v) => v.value === "")).toBe(true);
  for (const { request } of collection.item.flatMap((folder) => folder.item)) {
    expect(request.method).toBe("GET");
    expect(request.auth.type).toBe(scim.includes(request.url.raw.slice("{{baseUrl}}".length)) ? "bearer" : "noauth");
  }
});

it("renders the curated reference from a credential-free local request and offers both downloads", async () => {
  const fetchSpec = vi.fn().mockResolvedValue({ ok: true, json: async () => spec });
  const createObjectURL = vi.fn().mockReturnValue("blob:fixture");
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
  const filenames: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { filenames.push(this.download); });
  vi.stubGlobal("fetch", fetchSpec);
  window.history.replaceState(null, "", "/admin/developers#reference");
  render(<Developers />);
  await screen.findByText("/scim/v2/Users");
  expect(screen.getAllByTestId("api-op")).toHaveLength(8);
  const users = screen.getByText("/scim/v2/Users").closest('[data-testid="api-op"]')!;
  fireEvent.click(within(users as HTMLElement).getByRole("button"));
  expect(within(users as HTMLElement).getByText(/Requires a SCIM provisioning token/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "Postman & OpenAPI" }));
  fireEvent.click(screen.getByRole("button", { name: /Download collection/ }));
  fireEvent.click(screen.getByRole("button", { name: "Download openapi.json" }));
  expect(filenames).toEqual(["ifora-api.postman_collection.json", "ifora-openapi.json"]);
  expect(createObjectURL).toHaveBeenCalledTimes(2);
  expect(fetchSpec).toHaveBeenCalledExactlyOnceWith("/developer-api/v1/openapi.json", { credentials: "same-origin" });
  expect(screen.queryByText(/Swagger UI|ReDoc/)).not.toBeInTheDocument();
});
