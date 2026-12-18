/** Reads the API's own OpenAPI document and derives what the developer page shows: operations, examples, code snippets, a Postman collection. */

export type Spec = { info: { title: string; version: string; description?: string }; paths: Record<string, Record<string, any>>; components?: { schemas?: Record<string, any>; securitySchemes?: Record<string, unknown> } };
export type Field = { name: string; type: string; required: boolean; description: string };
export type Operation = {
  key: string;
  method: string;
  path: string;
  summary: string;
  description: string;
  tag: string;
  params: (Field & { in: string })[];
  bodyFields: Field[] | null;
  bodyExample: unknown;
  bodyContentType: string | null;
  responses: { code: string; description: string }[];
  scimBearer: boolean;
  responseType: "json" | "text";
};

const METHODS = ["get", "post", "put", "patch", "delete"];

function deref(spec: Spec, s: any, depth = 0): any {
  if (s && typeof s === "object" && s.$ref && depth < 8) return deref(spec, spec.components?.schemas?.[String(s.$ref).split("/").pop() as string], depth + 1);
  return s ?? {};
}

function typeOf(spec: Spec, s: any): string {
  if (s?.$ref) return String(s.$ref).split("/").pop() as string;
  if (!s) return "any";
  if (s.enum) return s.enum.map(String).join(" | ");
  const alt = s.anyOf ?? s.oneOf;
  if (alt) return Array.from(new Set(alt.map((x: any) => typeOf(spec, x)))).join(" | ");
  if (s.allOf) return s.allOf.map((x: any) => typeOf(spec, x)).join(" & ");
  if (s.type === "array") return `${typeOf(spec, s.items ?? {})}[]`;
  if (s.type) return s.format ? `${s.type} (${s.format})` : s.type;
  return "object";
}

function fieldsOf(spec: Spec, schema: any): Field[] {
  const s = deref(spec, schema);
  const merged: Record<string, any> = { ...(s.properties ?? {}) };
  const required: string[] = [...(s.required ?? [])];
  for (const part of s.allOf ?? []) {
    const p = deref(spec, part);
    Object.assign(merged, p.properties ?? {});
    required.push(...(p.required ?? []));
  }
  return Object.entries(merged).map(([name, v]: [string, any]) => ({ name, type: typeOf(spec, v), required: required.includes(name), description: deref(spec, v).description ?? "" }));
}

export function example(spec: Spec, schema: any, depth = 0): unknown {
  const s = deref(spec, schema);
  if (s.example !== undefined) return s.example;
  if (s.default !== undefined && s.default !== null) return s.default;
  if (s.enum?.length) return s.enum[0];
  const alt = s.anyOf ?? s.oneOf;
  if (alt) return example(spec, alt.find((x: any) => x?.type !== "null") ?? alt[0], depth + 1);
  if (s.allOf || s.properties) {
    if (depth > 4) return {};
    const out: Record<string, unknown> = {};
    for (const f of fieldsOf(spec, s)) {
      const src = s.properties?.[f.name] ?? (s.allOf ?? []).map((p: any) => deref(spec, p).properties?.[f.name]).find(Boolean);
      if (f.required || depth === 0) out[f.name] = example(spec, src, depth + 1);
    }
    return out;
  }
  switch (s.type) {
    case "string":
      return s.format === "email" ? "user@example.com" : s.format === "date-time" ? "2026-01-01T00:00:00Z" : s.format === "uri" ? "https://example.com" : "string";
    case "integer":
    case "number":
      return 0;
    case "boolean":
      return false;
    case "array":
      return depth > 4 ? [] : [example(spec, s.items ?? {}, depth + 1)];
    default:
      return {};
  }
}

export function operations(spec: Spec): Operation[] {
  const out: Operation[] = [];
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const method of METHODS) {
      const op = item[method];
      if (!op) continue;
      const params = [...(item.parameters ?? []), ...(op.parameters ?? [])].map((p: any) => ({
        name: p.name, in: p.in, type: typeOf(spec, p.schema), required: !!p.required, description: p.description ?? "",
      }));
      const content = op.requestBody?.content ?? {};
      const ct = content["application/json"] ? "application/json" : Object.keys(content)[0] ?? null;
      const bodySchema = ct ? content[ct]?.schema : null;
      out.push({
        key: `${method} ${path}`,
        method: method.toUpperCase(),
        path,
        summary: op.summary ?? "",
        description: op.description ?? "",
        tag: op.tags?.[0] ?? "other",
        params,
        bodyFields: bodySchema ? fieldsOf(spec, bodySchema) : null,
        bodyExample: bodySchema && ct === "application/json" ? example(spec, bodySchema) : null,
        bodyContentType: ct,
        responses: Object.entries(op.responses ?? {}).map(([code, r]: [string, any]) => ({ code, description: r?.description ?? "" })),
        scimBearer: !!op.security?.some((scheme: Record<string, unknown>) => "scimBearer" in scheme),
        responseType: op.responses?.["200"]?.content?.["application/samlmetadata+xml"] ? "text" : "json",
      });
    }
  }
  return out;
}

export function tagsOf(ops: Operation[]): { tag: string; count: number }[] {
  const m = new Map<string, number>();
  for (const o of ops) m.set(o.tag, (m.get(o.tag) ?? 0) + 1);
  return Array.from(m, ([tag, count]) => ({ tag, count })).sort((a, b) => a.tag.localeCompare(b.tag));
}

export function snippets(op: Operation, base: string): { curl: string; python: string; javascript: string } {
  const url = base + op.path;
  return {
    curl: `curl -X ${op.method}${op.scimBearer ? ' -H "Authorization: Bearer $IFORA_SCIM_TOKEN"' : ""} "${url}"`,
    python: [
      ...(op.scimBearer ? ["import os"] : []), "import requests",
      `r = requests.get("${url}"${op.scimBearer ? `, headers={"Authorization": f"Bearer {os.environ['IFORA_SCIM_TOKEN']}"}` : ""})`,
      "r.raise_for_status()", op.responseType === "json" ? "print(r.json())" : "print(r.text)",
    ].join("\n"),
    javascript: [
      `const res = await fetch("${url}"${op.scimBearer ? ', { headers: { Authorization: `Bearer ${process.env.IFORA_SCIM_TOKEN}` } }' : ""});`,
      "if (!res.ok) throw new Error(await res.text());",
      `console.log(await res.${op.responseType}());`,
    ].join("\n"),
  };
}

/** Postman collection for the curated public reference. No credentials or deployment URL are stored. */
export function postmanCollection(spec: Spec, ops: Operation[]): unknown {
  const folders = new Map<string, unknown[]>();
  for (const op of ops) {
    const path = op.path.split("/").filter(Boolean);
    const list = folders.get(op.tag) ?? [];
    list.push({ name: op.summary, request: {
      method: op.method, description: op.description,
      auth: op.scimBearer ? { type: "bearer", bearer: [{ key: "token", value: "{{scimToken}}", type: "string" }] } : { type: "noauth" },
      url: { raw: "{{baseUrl}}" + op.path, host: ["{{baseUrl}}"], path,
        query: op.params.map((p) => ({ key: p.name, value: "", description: p.description, disabled: !p.required })) },
    } });
    folders.set(op.tag, list);
  }
  return {
    info: { name: `${spec.info.title} ${spec.info.version}`, description: spec.info.description,
      schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" },
    variable: [{ key: "baseUrl", value: "" }, { key: "scimToken", value: "" }],
    item: Array.from(folders, ([name, item]) => ({ name, item })),
  };
}

export function download(filename: string, content: string, type = "application/json") {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
