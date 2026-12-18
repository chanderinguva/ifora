import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import AuditPage from "@/app/admin/audit/page";

vi.mock("@/lib/http", async (original) => ({
  ...await original<typeof import("@/lib/http")>(),
  http: vi.fn(async (url: string) => url.endsWith("/actions") ? { items: [] } : { Resources: [], totalResults: 0 }),
}));

it("names filters in a dialog, writes only on valid submit, and preserves apply and delete", async () => {
  const key = "idf.audit.saved";
  localStorage.removeItem(key);
  // jsdom does not implement the modal lifecycle.
  const dialogProto = HTMLDialogElement.prototype;
  const showModal = Object.getOwnPropertyDescriptor(dialogProto, "showModal");
  const close = Object.getOwnPropertyDescriptor(dialogProto, "close");
  Object.defineProperties(dialogProto, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
  });
  const view = render(<AuditPage />);
  try {
    await act(async () => {});
    const search = screen.getByRole("textbox", { name: "Search events" });
    fireEvent.change(search, { target: { value: "fixture" } });
    const open = () => {
      fireEvent.click(screen.getByTestId("audit-save-filter"));
      return within(screen.getByRole("dialog", { name: "Save filter" }));
    };
    let modal = open();
    expect(modal.getByRole("button", { name: "Save filter" })).toBeDisabled();
    fireEvent.change(modal.getByLabelText("Filter name"), { target: { value: "  " } });
    expect(modal.getByRole("button", { name: "Save filter" })).toBeDisabled();
    fireEvent.click(modal.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByTestId("audit-save-filter")).toHaveFocus();
    expect(localStorage.getItem(key)).toBeNull();

    modal = open();
    fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
    expect(screen.getByTestId("audit-save-filter")).toHaveFocus();
    expect(localStorage.getItem(key)).toBeNull();
    modal = open();
    const input = modal.getByLabelText("Filter name");
    fireEvent.change(input, { target: { value: "  Login checks  " } });
    fireEvent.submit(input.closest("form")!);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByTestId("audit-save-filter")).toHaveFocus();
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ "Login checks": {
      q: "fixture", action: "", range: "any", target_type: "", target_id: "",
    } });
    fireEvent.change(search, { target: { value: "new search" } });
    fireEvent.click(screen.getByRole("button", { name: "Login checks" }));
    expect(search).toHaveValue("fixture");
    fireEvent.click(screen.getByRole("button", { name: "Delete saved filter Login checks" }));
    expect(localStorage.getItem(key)).toBe("{}");
  } finally {
    view.unmount();
    if (showModal) Object.defineProperty(dialogProto, "showModal", showModal); else Reflect.deleteProperty(dialogProto, "showModal");
    if (close) Object.defineProperty(dialogProto, "close", close); else Reflect.deleteProperty(dialogProto, "close");
    localStorage.removeItem(key);
  }
});
