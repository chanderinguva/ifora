import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

test("Developers uses the curated static reference with accurate examples and downloads", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (request) => requests.push(new URL(request.url()).pathname));
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/me") {
      return route.fulfill({ json: { user: { id: 1, email: "admin@example.test", first_name: "Fixture",
        last_name: "Admin", is_admin: true, is_super_admin: true, roles: [] } } });
    }
    if (path === "/api/v1/me/admin-access") return route.fulfill({ json: { access: {} } });
    return route.abort();
  });
  await page.goto("/admin/developers#reference");
  await expect(page.getByRole("heading", { name: "Developers" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Public API documentation" })).toBeVisible();
  await expect(page.getByTestId("api-op")).toHaveCount(8);
  await page.getByLabel("Search endpoints").fill("/scim/v2/Users");
  await expect(page.getByTestId("api-op")).toHaveCount(1);
  await page.getByTestId("api-op").getByRole("button").click();
  await expect(page.getByLabel("curl example")).toContainText("Authorization: Bearer $IFORA_SCIM_TOKEN");
  await page.getByRole("tab", { name: "Python" }).click();
  await expect(page.getByLabel("python example")).toContainText("requests.get(");
  await page.getByLabel("Search endpoints").fill("/saml/metadata");
  await page.getByTestId("api-op").getByRole("button").click();
  await expect(page.getByLabel("curl example")).not.toContainText("Authorization");
  await page.getByRole("tab", { name: "JavaScript" }).click();
  await expect(page.getByLabel("javascript example")).toContainText("res.text()");

  await page.getByRole("tab", { name: "Postman & OpenAPI" }).click();
  const downloadCollection = async () => {
    const [file] = await Promise.all([page.waitForEvent("download"), page.getByTestId("download-postman").click()]);
    return readFileSync((await file.path())!);
  };
  await page.clock.setFixedTime(new Date("2026-01-01T00:00:00Z"));
  const collectionBytes = await downloadCollection();
  await page.clock.setFixedTime(new Date("2026-01-02T00:00:00Z"));
  expect(await downloadCollection()).toEqual(collectionBytes);
  const collection = JSON.parse(collectionBytes.toString("utf8"));
  expect(collection.info.schema).toContain("v2.1.0");
  expect(collection.variable).toEqual([{ key: "baseUrl", value: "" }, { key: "scimToken", value: "" }]);
  const items = collection.item.flatMap((folder: { item: unknown[] }) => folder.item);
  expect(items).toHaveLength(8);
  expect(items.every(({ request }: { request: { method: string } }) => request.method === "GET")).toBe(true);
  const [schemaFile] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download openapi.json" }).click()]);
  const spec = JSON.parse(readFileSync((await schemaFile.path())!, "utf8"));
  expect(Object.keys(spec.paths)).toHaveLength(8);
  expect(spec.paths["/scim/v2/Groups"].get.security).toEqual([{ scimBearer: [] }]);
  expect(spec.paths["/saml/metadata"].get.security).toEqual([]);
  await expect(page.getByRole("link", { name: /Swagger UI|ReDoc/ })).toHaveCount(0);

  await page.getByRole("tab", { name: "SDKs" }).click();
  await expect(page.getByLabel("Generator commands")).toContainText("-i ifora-openapi.json");
  await expect(page.getByLabel("Python SDK example")).toContainText("from ifora import Client");
  await page.getByRole("tab", { name: "MCP" }).click();
  await expect(page.getByText(/not an admin or agent integration contract/)).toBeVisible();
  expect(requests).toContain("/developer-api/v1/openapi.json");
  expect(requests).not.toContain("/openapi.json");
});
