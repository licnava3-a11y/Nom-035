// @vitest-environment happy-dom
import * as React from "react";
import { createElement } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExpenseRequest } from "../drizzle/schema";
import ExpenseRequests from "../client/src/pages/ExpenseRequests";
import {
  formatExpenseAmount,
  normalizeExpenseAmount,
  type ExpenseAmount,
} from "../client/src/lib/expenseAmount";

// Local unit/runtime boundaries only. Real page, React, ProtectedButton and Radix
// ConfirmDialog; no HTTP, DB, OAuth, external services, or E2E interception.
const harness = vi.hoisted(() => ({
  requests: [] as ExpenseRequest[] | undefined,
  isLoading: false,
  queryError: null as { message: string } | null,
  refetch: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
  approve: vi.fn(),
  onDeleteSuccess: undefined as (() => void) | undefined,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    hasPermission: () => true,
    hasAllPermissions: () => true,
    hasAnyPermission: () => true,
  }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    financial: {
      getAllExpenseRequests: {
        useQuery: () => ({
          data: harness.requests,
          isLoading: harness.isLoading,
          error: harness.queryError,
          refetch: harness.refetch,
        }),
      },
      createExpenseRequest: {
        useMutation: () => ({ mutate: harness.create, isPending: false }),
      },
      updateExpenseRequest: {
        useMutation: () => ({ mutate: harness.update, isPending: false }),
      },
      deleteExpenseRequest: {
        useMutation: (options: { onSuccess: () => void }) => {
          harness.onDeleteSuccess = options.onSuccess;
          return { mutate: harness.delete, isPending: false };
        },
      },
      approveExpenseRequest: {
        useMutation: () => ({ mutate: harness.approve, isPending: false }),
      },
    },
  },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function expense(overrides: Partial<ExpenseRequest> = {}): ExpenseRequest {
  return {
    id: 731,
    folio: "E2E-GASTO-CONF",
    solicitanteId: 7,
    monto: "100.00",
    moneda: "MXN",
    concepto: "E2E Solicitud Confirmación",
    descripcion: null,
    categoria: "otro",
    fechaSolicitud: new Date("2026-12-05T12:00:00Z"),
    fechaRequerida: null,
    estado: "pendiente",
    aprobadorId: null,
    fechaAprobacion: null,
    comentariosAprobador: null,
    archivoUrl: null,
    createdAt: new Date("2026-12-05T12:00:00Z"),
    updatedAt: new Date("2026-12-05T12:00:00Z"),
    ...overrides,
  };
}

function expenseRow(folio = "E2E-GASTO-CONF") {
  return screen.getByRole("cell", { name: folio, exact: true }).closest("tr")!;
}

function deleteButton(folio = "E2E-GASTO-CONF") {
  const button = within(expenseRow(folio)).getByRole("button", { name: `Eliminar solicitud de gasto ${folio}` });
  expect(button).toBeEnabled();
  return button;
}

function openDelete(folio = "E2E-GASTO-CONF") {
  fireEvent.click(deleteButton(folio));
  return screen.getByRole("alertdialog", { name: "¿Eliminar solicitud de gasto?" });
}

beforeEach(() => {
  // tRPC is a local boundary even when the Quality Gate supplies a disposable DB.
  // Any accidental real HTTP call must fail rather than consume CI credentials.
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network prohibited in expenses runtime tests"); }));
  vi.clearAllMocks();
  vi.stubGlobal("React", React); // Repository Vitest uses the classic JSX transform.
  harness.requests = [expense()];
  harness.isLoading = false;
  harness.queryError = null;
  harness.onDeleteSuccess = undefined;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Expense DECIMAL(10,2) normalization and monetary display", () => {
  it.each<[ExpenseAmount, string]>([
    ["100.00", "100.00"],
    ["0.01", "0.01"],
    ["0.10", "0.10"],
    ["0.29", "0.29"],
    ["99999999.99", "99999999.99"],
    ["-99999999.99", "-99999999.99"],
    ["12345678.91", "12345678.91"],
    [" 00100.5 ", "100.50"],
    ["+12", "12.00"],
    ["-0.00", "0.00"],
    ["-0.01", "-0.01"],
    [100, "100.00"],
    [0, "0.00"],
    [0.1, "0.10"],
    [0.29, "0.29"],
    [99999999.99, "99999999.99"],
  ])("normalizes %j without changing cents", (value, expected) => {
    expect(normalizeExpenseAmount(value)).toBe(expected);
  });

  it.each<ExpenseAmount>([
    null, undefined, "", "   ", "NaN", "Infinity", "no válido", "100abc",
    "1,000.00", "$100.00", "1e2", "0x10", "1.005", "100000000.00",
    "-100000000.00", "1.", Number.NaN, Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY, 1.005, 100000000,
  ])("keeps invalid/missing %j distinct from a real zero", value => {
    expect(normalizeExpenseAmount(value)).toBeNull();
    expect(formatExpenseAmount(value)).toBe("—");
  });

  it.each<[ExpenseAmount, string]>([
    ["100.00", "$100.00"],
    ["0.00", "$0.00"],
    ["0.29", "$0.29"],
    ["1234.56", "$1,234.56"],
    ["99999999.99", "$99,999,999.99"],
    ["-0.01", "-$0.01"],
  ])("formats %j as MXN with exactly two decimals", (value, expected) => {
    expect(formatExpenseAmount(value)).toBe(expected);
  });

  it("keeps legitimate alternate currencies instead of relabeling them MXN", () => {
    expect(formatExpenseAmount("100.00", "USD")).toBe("USD 100.00");
    expect(formatExpenseAmount("100.00", "EUR")).toBe("EUR 100.00");
  });

  it("does not lose a cent across deterministic values within the schema range", () => {
    for (let index = 1; index <= 1000; index++) {
      const integer = (index * 7919) % 100000000;
      const cents = String(index % 100).padStart(2, "0");
      const decimal = `${integer}.${cents}`;
      expect(normalizeExpenseAmount(decimal)).toBe(decimal);
      expect(formatExpenseAmount(decimal).replace(/[$,]/g, "")).toBe(decimal);
    }
  });
});

describe("ExpenseRequests real UI runtime with isolated API boundary", () => {
  it("shows a loading status instead of silently rendering an empty table", () => {
    harness.requests = undefined;
    harness.isLoading = true;
    render(createElement(ExpenseRequests));
    expect(screen.getByRole("status")).toHaveTextContent("Cargando solicitudes de gasto...");
    expect(screen.queryByText("No hay solicitudes de gasto registradas")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(harness.delete).not.toHaveBeenCalled();
  });

  it("surfaces API failure and retries without treating an unavailable result as no records", () => {
    harness.requests = undefined;
    harness.queryError = { message: "Error de consulta sintético" };
    render(createElement(ExpenseRequests));
    expect(screen.getByRole("alert")).toHaveTextContent("No se pudieron cargar las solicitudes de gasto. Error de consulta sintético");
    expect(screen.queryByText("No hay solicitudes de gasto registradas")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reintentar carga de gastos" }));
    expect(harness.refetch).toHaveBeenCalledOnce();
    expect(harness.delete).not.toHaveBeenCalled();
  });

  it("shows the empty message only for a successful empty array", () => {
    harness.requests = [];
    render(createElement(ExpenseRequests));
    expect(screen.getByText("No hay solicitudes de gasto registradas")).toBeVisible();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(harness.delete).not.toHaveBeenCalled();
  });

  it("keeps cached legitimate rows on refetch error and recovers after a successful retry", () => {
    harness.queryError = { message: "Error transitorio sintético" };
    const view = render(createElement(ExpenseRequests));
    expect(expenseRow()).toBeVisible();
    expect(deleteButton()).toBeEnabled();
    expect(screen.getByRole("alert")).toHaveTextContent("Error transitorio sintético");
    fireEvent.click(screen.getByRole("button", { name: "Reintentar carga de gastos" }));
    expect(harness.refetch).toHaveBeenCalledOnce();
    harness.queryError = null;
    view.rerender(createElement(ExpenseRequests));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(expenseRow()).toBeVisible();
    expect(harness.delete).not.toHaveBeenCalled();
  });

  it("renders the required folio with MySQL decimal string and active actions", () => {
    render(createElement(ExpenseRequests));
    const row = expenseRow();
    expect(within(row).getByRole("cell", { name: "$100.00", exact: true })).toBeVisible();
    expect(within(row).getByRole("cell", { name: "E2E Solicitud Confirmación" })).toBeVisible();
    expect(deleteButton()).toBeEnabled();
    expect(harness.delete).not.toHaveBeenCalled();
  });

  it("opens the real destructive dialog, then Cancelar keeps the row and never mutates", () => {
    render(createElement(ExpenseRequests));
    const dialog = openDelete();
    expect(dialog).toHaveAttribute("aria-labelledby");
    expect(dialog).toHaveAttribute("aria-describedby");
    expect(within(dialog).getByText("Esta acción no se puede deshacer. La solicitud será eliminada permanentemente.")).toBeVisible();
    expect(within(dialog).getByText(/Se eliminará la solicitud y todos sus documentos adjuntos/)).toBeVisible();
    expect(within(dialog).getByRole("button", { name: "Eliminar", exact: true })).toHaveClass("bg-destructive");
    expect(harness.delete).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancelar", exact: true }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(expenseRow()).toBeVisible();
    expect(harness.delete).not.toHaveBeenCalled();
    expect(harness.refetch).not.toHaveBeenCalled();
  });

  it("confirmation invokes only the selected ID and success refreshes the list", () => {
    harness.requests!.push(expense({ id: 732, folio: "GASTO-OTRO", monto: "0.29" }));
    const view = render(createElement(ExpenseRequests));
    let dialog = openDelete("GASTO-OTRO");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancelar", exact: true }));
    expect(harness.delete).not.toHaveBeenCalled();
    dialog = openDelete();
    fireEvent.click(within(dialog).getByRole("button", { name: "Eliminar", exact: true }));
    expect(harness.delete).toHaveBeenCalledTimes(1);
    expect(harness.delete).toHaveBeenCalledWith({ id: 731 });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    // Local simulated API success; this deliberately makes no persistence claim.
    harness.requests = harness.requests!.filter(request => request.id !== 731);
    harness.onDeleteSuccess!();
    expect(harness.refetch).toHaveBeenCalledOnce();
    view.rerender(createElement(ExpenseRequests));
    expect(screen.queryByRole("cell", { name: "E2E-GASTO-CONF", exact: true })).not.toBeInTheDocument();
    expect(expenseRow("GASTO-OTRO")).toBeVisible();
  });

  it("Escape closes confirmation without deleting a decimal-string row", () => {
    render(createElement(ExpenseRequests));
    openDelete();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape", code: "Escape" });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(expenseRow()).toBeVisible();
    expect(harness.delete).not.toHaveBeenCalled();
  });

  it.each<ExpenseAmount>([null, undefined, "not-a-decimal", Number.NaN, "100.001", 100])(
    "handles a defensive boundary amount %j without losing the row or delete action",
    amount => {
      // The schema is non-null string; these deliberately probe malformed UI inputs.
      harness.requests = [expense({ monto: amount as ExpenseRequest["monto"] })];
      render(createElement(ExpenseRequests));
      expect(within(expenseRow()).getByRole("cell", {
        name: amount === 100 ? "$100.00" : "—", exact: true,
      })).toBeVisible();
      openDelete();
      fireEvent.click(screen.getByRole("button", { name: "Cancelar", exact: true }));
      expect(expenseRow()).toBeVisible();
      expect(harness.delete).not.toHaveBeenCalled();
    },
  );

  it("editing and submitting preserve an exact maximum-size decimal as a string", () => {
    harness.requests = [expense({ monto: "99999999.99" })];
    render(createElement(ExpenseRequests));
    const editButton = expenseRow().querySelector("svg.lucide-pen, svg.lucide-square-pen")?.closest("button");
    expect(editButton).toBeDefined();
    fireEvent.click(editButton!);
    const dialog = screen.getByRole("dialog", { name: "Editar Solicitud de Gasto" });
    expect(within(dialog).getByRole("spinbutton")).toHaveValue(99999999.99);
    fireEvent.click(within(dialog).getByRole("button", { name: "Actualizar", exact: true }));
    expect(harness.update).toHaveBeenCalledTimes(1);
    expect(harness.update).toHaveBeenCalledWith({
      id: 731,
      folio: "E2E-GASTO-CONF",
      monto: "99999999.99",
      concepto: "E2E Solicitud Confirmación",
      categoria: "otro",
      fechaSolicitud: "2026-12-05",
    });
  });

  it("editing a missing amount leaves the field empty rather than inventing zero", () => {
    harness.requests = [expense({ monto: null as unknown as string })];
    render(createElement(ExpenseRequests));
    const editButton = expenseRow().querySelector("svg.lucide-pen, svg.lucide-square-pen")?.closest("button");
    expect(editButton).toBeDefined();
    fireEvent.click(editButton!);
    const dialog = screen.getByRole("dialog", { name: "Editar Solicitud de Gasto" });
    expect(within(dialog).getByRole("spinbutton")).toHaveValue(null);
    expect(harness.update).not.toHaveBeenCalled();
  });
});
