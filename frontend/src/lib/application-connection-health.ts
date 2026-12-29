import { SIGN_ON_LABEL, type AppSummary } from "@/lib/applications";

export type SetupCategory = "needs-setup" | "configured" | "inactive-na" | "unknown";
export type SetupFilter = "all" | SetupCategory;
type SignOnEvidence = { method: string; detail: string; state: "configured" | "missing" | "na" | "unknown"; section: "General" | "Sign On" | null };
type ProvisioningEvidence = { label: string; state: "on" | "off" | "absent" | "unknown" };
type ReviewSection = "General" | "Sign On" | "Assignments" | "Provisioning";

export const SETUP_FILTERS: { value: SetupFilter; label: string }[] = [
  { value: "all", label: "All results" },
  { value: "needs-setup", label: "Needs setup" },
  { value: "configured", label: "Configured evidence" },
  { value: "inactive-na", label: "Inactive or N/A" },
  { value: "unknown", label: "Unknown" },
];

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positiveId(value: unknown): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function hasText(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** Refuse a malformed list rather than silently dropping rows and inventing counts. */
export function readApplicationRows(value: unknown): AppSummary[] | null {
  if (!record(value) || !Array.isArray(value.items)) return null;
  const ids = new Set<number>();
  for (const app of value.items) {
    if (!record(app) || typeof app.id !== "number" || !positiveId(app.id) || typeof app.name !== "string" || ids.has(app.id)) return null;
    ids.add(app.id);
  }
  return value.items as AppSummary[];
}

function signOnEvidence(app: AppSummary): SignOnEvidence {
  const unknown = (method: string, section: ReviewSection | null): SignOnEvidence => ({
    method, detail: "Setup evidence unknown", state: "unknown",
    section: section === "General" || section === "Sign On" ? section : null,
  });
  switch (app.sign_on_mode) {
    case "none":
      return { method: SIGN_ON_LABEL.none, detail: "Not applicable", state: "na", section: null };
    case "bookmark":
      if (app.launch_url === null || typeof app.launch_url === "string" && !hasText(app.launch_url))
        return { method: SIGN_ON_LABEL.bookmark, detail: "Launch URL missing", state: "missing", section: "General" };
      return hasText(app.launch_url)
        ? { method: SIGN_ON_LABEL.bookmark, detail: "Launch URL present (not SSO)", state: "configured", section: "General" }
        : unknown(SIGN_ON_LABEL.bookmark, "General");
    case "oidc":
      if (app.oidc_client === null)
        return { method: SIGN_ON_LABEL.oidc, detail: "Client not linked", state: "missing", section: "Sign On" };
      if (!record(app.oidc_client) || !positiveId(app.oidc_client.id)
        || !hasText(app.oidc_client.client_id) || !hasText(app.oidc_client.name))
        return unknown(SIGN_ON_LABEL.oidc, "Sign On");
      if (app.oidc_client.client_type === "service")
        return { method: SIGN_ON_LABEL.oidc, detail: "Client linked (machine-to-machine)", state: "configured", section: "Sign On" };
      if (app.oidc_client.client_type === "public" || app.oidc_client.client_type === "confidential")
        return { method: SIGN_ON_LABEL.oidc, detail: "Client linked", state: "configured", section: "Sign On" };
      return unknown(SIGN_ON_LABEL.oidc, "Sign On");
    case "saml":
      if (app.saml === null)
        return { method: SIGN_ON_LABEL.saml, detail: "Provider missing", state: "missing", section: "Sign On" };
      return record(app.saml) && hasText(app.saml.sp_entity_id) && hasText(app.saml.acs_url)
        ? { method: SIGN_ON_LABEL.saml, detail: "Provider present", state: "configured", section: "Sign On" }
        : unknown(SIGN_ON_LABEL.saml, "Sign On");
    case "swa":
      if (app.swa === null)
        return { method: SIGN_ON_LABEL.swa, detail: "Configuration missing", state: "missing", section: "Sign On" };
      return record(app.swa) && hasText(app.swa.login_url)
        ? { method: SIGN_ON_LABEL.swa, detail: "Configuration present", state: "configured", section: "Sign On" }
        : unknown(SIGN_ON_LABEL.swa, "Sign On");
    default:
      return unknown("Unknown sign-on method", "General");
  }
}

function provisioningEvidence(app: AppSummary): ProvisioningEvidence {
  if (app.provisioning === null) return { label: "Not configured", state: "absent" };
  if (!record(app.provisioning) || !positiveId(app.provisioning.id)
    || (app.provisioning.kind !== "scim" && app.provisioning.kind !== "rest")
    || typeof app.provisioning.enabled !== "boolean") return { label: "Unknown setting", state: "unknown" };
  const label = app.provisioning.kind === "scim" ? "SCIM" : "REST";
  return { label: label + (app.provisioning.enabled ? " (on)" : " (off)"), state: app.provisioning.enabled ? "on" : "off" };
}

/** Saved configuration facts only. No probe, launch or claim that a connection works. */
export function connectionSetup(app: AppSummary) {
  const signOn = signOnEvidence(app);
  const provisioning = provisioningEvidence(app);
  const active = app.status === "active" ? true : app.status === "inactive" ? false : null;
  const visible = typeof app.visible === "boolean" ? app.visible : null;
  const assignmentRequired = typeof app.require_assignment === "boolean" ? app.require_assignment : null;
  const userRecords = count(app.assigned_users);
  const groupRecords = count(app.assigned_groups);
  const noAssignmentRecords = active === true && assignmentRequired === true && userRecords === 0 && groupRecords === 0;
  const unknown = signOn.state === "unknown" || active === null || visible === null
    || assignmentRequired === null || userRecords === null || groupRecords === null || provisioning.state === "unknown";
  // An inactive app is not an immediate setup task. N/A for sign-on stays separate from lifecycle status in the row.
  const category: SetupCategory = active === false ? "inactive-na"
    : active === true && (signOn.state === "missing" || noAssignmentRecords) ? "needs-setup"
    : unknown ? "unknown"
    : signOn.state === "na" ? "inactive-na"
    : "configured";
  const sections = new Set<ReviewSection>();
  if (active !== true || visible === null || assignmentRequired === null) sections.add("General");
  if (signOn.section !== null) sections.add(signOn.section);
  if (noAssignmentRecords || (assignmentRequired !== false && (userRecords === null || groupRecords === null))) sections.add("Assignments");
  if (provisioning.state !== "absent") sections.add("Provisioning");
  if (!sections.size) sections.add("General");
  return { signOn, provisioning, active, visible, assignmentRequired, userRecords, groupRecords, noAssignmentRecords, category, sections: [...sections] };
}
