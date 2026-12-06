// @vitest-environment happy-dom
import * as React from "react";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { fireEvent, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import EfirmaSAT from "../client/src/pages/EfirmaSAT";

// Local UI boundaries only. The page, table row, Trash2, permissions hook,
// ConfirmDialog and Radix focus/cancel behavior are the production components.
// No E2E, HTTP, credentials, storage or real database is used.
const ui = vi.hoisted(() => ({
  user: { id: 7, role: "admin", customPermissions: null } as {
    id: number;
    role: string;
    customPermissions: Record<string, boolean> | null;
  } | null,
  rows: [] as Array<Record<string, unknown>>,
  mutate: vi.fn(),
  refetch: vi.fn(),
  refetchActive: vi.fn(),
  upload: vi.fn(),
  validate: vi.fn(),
  isPending: false,
  onSuccess: undefined as (() => void) | undefined,
  onError: undefined as ((error: Error) => void) | undefined,
}));

vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: ui.user }) }));
vi.mock("../client/src/lib/trpc", () => ({
  trpc: {
    digitalCertificates: {
      list: { useQuery: () => ({ data: ui.rows, isLoading: false, refetch: ui.refetch }) },
      getActiveCertificate: {
        useQuery: () => ({ data: ui.rows[0] ?? null, refetch: ui.refetchActive }),
      },
      upload: { useMutation: () => ({ mutate: ui.upload }) },
      validateWithSAT: { useMutation: () => ({ mutate: ui.validate, isPending: false }) },
      delete: {
        useMutation: (options: { onSuccess: () => void; onError: (error: Error) => void }) => {
          ui.onSuccess = options.onSuccess;
          ui.onError = options.onError;
          return { mutate: ui.mutate, isPending: ui.isPending };
        },
      },
    },
  },
}));

let root: Root;
let container: HTMLDivElement;
let uncaughtErrors: unknown[];

async function render() {
  await act(async () => root.render(createElement(EfirmaSAT)));
  expect(uncaughtErrors).toEqual([]);
}

function row(name = "Certificado local existente") {
  const cell = within(container).getByRole("cell", { name, exact: true });
  return cell.closest("tr")!;
}

function deleteButton(name = "Certificado local existente") {
  return within(row(name)).getByRole("button", { name: `Eliminar certificado ${name}`, exact: true });
}

async function click(element: HTMLElement) {
  await act(async () => fireEvent.click(element));
}

async function open(name = "Certificado local existente") {
  await click(deleteButton(name));
  return within(document.body).getByRole("alertdialog", { name: "¿Eliminar certificado digital?" });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("alert", vi.fn());
  ui.user = { id: 7, role: "admin", customPermissions: null };
  ui.isPending = false;
  ui.rows = [
    {
      id: 21,
      certificateName: "Certificado local existente",
      validFrom: new Date("2025-01-01T00:00:00Z"),
      validUntil: new Date("2099-01-01T00:00:00Z"),
      status: "active",
      issuer: "Emisor local",
      serialNumber: "LOCAL-21",
    },
    {
      id: 22,
      certificateName: "Segundo certificado local",
      validFrom: new Date("2025-01-01T00:00:00Z"),
      validUntil: new Date("2099-01-01T00:00:00Z"),
      status: "active",
      issuer: "Emisor local",
      serialNumber: "LOCAL-22",
    },
  ];
  uncaughtErrors = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container, { onUncaughtError: error => uncaughtErrors.push(error) });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(ui.upload).not.toHaveBeenCalled();
  expect(ui.validate).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Certificados: eliminación accesible desde una fila existente", () => {
  it("renders exactly one named deletion control in the real table row", async () => {
    await render();
    expect(row()).toHaveTextContent("LOCAL-21");
    expect(within(row()).getAllByRole("button", { name: /Eliminar certificado/ })).toHaveLength(1);
    expect(deleteButton()).toBeEnabled();
    expect(deleteButton().querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(ui.mutate).not.toHaveBeenCalled();
  });

  it("opens the real accessible confirmation, focuses Cancelar and cancels without mutation or row changes", async () => {
    await render();
    const originalRows = structuredClone(ui.rows);
    const dialog = await open();
    expect(dialog).toHaveAttribute("aria-labelledby");
    expect(dialog).toHaveAttribute("aria-describedby");
    expect(dialog).toHaveTextContent("Esta acción no se puede deshacer.");
    expect(dialog).toHaveTextContent("Se eliminará el certificado, la llave privada y todos los registros de validación");
    expect(within(dialog).getByRole("button", { name: "Cancelar", exact: true })).toHaveFocus();
    await click(within(dialog).getByRole("button", { name: "Cancelar", exact: true }));
    expect(within(document.body).queryByRole("alertdialog")).toBeNull();
    expect(row()).toBeInTheDocument();
    expect(ui.rows).toEqual(originalRows);
    expect(ui.mutate).not.toHaveBeenCalled();
    expect(ui.refetch).not.toHaveBeenCalled();
  });

  it("Escape dismisses without mutation", async () => {
    await render();
    const dialog = await open();
    await act(async () => { fireEvent.keyDown(dialog, { key: "Escape", code: "Escape" }); });
    expect(within(document.body).queryByRole("alertdialog")).toBeNull();
    expect(row()).toBeInTheDocument();
    expect(ui.mutate).not.toHaveBeenCalled();
  });

  it("cancel then confirm another row sends only that row's ID once", async () => {
    await render();
    const cancelled = await open();
    await click(within(cancelled).getByRole("button", { name: "Cancelar", exact: true }));
    const confirmed = await open("Segundo certificado local");
    expect(ui.mutate).not.toHaveBeenCalled();
    await click(within(confirmed).getByRole("button", { name: "Eliminar", exact: true }));
    expect(ui.mutate).toHaveBeenCalledTimes(1);
    expect(ui.mutate).toHaveBeenCalledWith({ id: 22 });
    expect(within(document.body).queryByRole("alertdialog")).toBeNull();
    // No optimistic removal: authoritative success/refetch owns row updates.
    expect(row("Segundo certificado local")).toBeInTheDocument();
  });

  it("refreshes both list and active certificate only after successful deletion", async () => {
    await render();
    const dialog = await open();
    await click(within(dialog).getByRole("button", { name: "Eliminar", exact: true }));
    expect(ui.refetch).not.toHaveBeenCalled();
    expect(ui.refetchActive).not.toHaveBeenCalled();
    await act(async () => { ui.onSuccess!(); });
    expect(ui.refetch).toHaveBeenCalledOnce();
    expect(ui.refetchActive).toHaveBeenCalledOnce();
    expect(alert).toHaveBeenCalledWith("Certificado eliminado");
  });

  it("retains the real row on backend error", async () => {
    await render();
    const dialog = await open();
    await click(within(dialog).getByRole("button", { name: "Eliminar", exact: true }));
    await act(async () => { ui.onError!(new Error("No autorizado")); });
    expect(row()).toBeInTheDocument();
    expect(ui.refetch).not.toHaveBeenCalled();
    expect(ui.refetchActive).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith("Error: No autorizado");
  });

  it("disables deletion in cards and rows while a request is pending", async () => {
    ui.isPending = true;
    await render();
    const buttons = within(container).getAllByRole("button", { name: /^Eliminar certificado / });
    expect(buttons).toHaveLength(4);
    buttons.forEach(button => expect(button).toBeDisabled());
  });

  it.each([
    { id: 7, role: "student", customPermissions: null },
    { id: 7, role: "admin", customPermissions: { can_delete: false } },
    null,
  ])("does not offer deletion without effective permission (%j)", async user => {
    ui.user = user;
    await render();
    expect(row()).toBeInTheDocument();
    expect(within(container).queryAllByRole("button", { name: /^Eliminar certificado / })).toHaveLength(0);
    expect(ui.mutate).not.toHaveBeenCalled();
  });

  it("honors a custom deletion grant", async () => {
    ui.user = { id: 7, role: "student", customPermissions: { can_delete: true } };
    await render();
    const dialog = await open();
    await click(within(dialog).getByRole("button", { name: "Eliminar", exact: true }));
    expect(ui.mutate).toHaveBeenCalledTimes(1);
    expect(ui.mutate).toHaveBeenCalledWith({ id: 21 });
  });

  it("closes confirmation and prevents deletion if permission is revoked while open", async () => {
    await render();
    const dialog = await open();
    const confirmation = within(dialog).getByRole("button", { name: "Eliminar", exact: true });
    ui.user = { id: 7, role: "admin", customPermissions: { can_delete: false } };
    await render();
    expect(within(document.body).queryByRole("alertdialog")).toBeNull();
    expect(confirmation.isConnected).toBe(false);
    expect(within(container).queryAllByRole("button", { name: /^Eliminar certificado / })).toHaveLength(0);
    // Incluso un evento pendiente sobre el control retirado no debe mutar.
    await click(confirmation);
    expect(ui.mutate).not.toHaveBeenCalled();
    expect(row()).toBeInTheDocument();
  });
});
