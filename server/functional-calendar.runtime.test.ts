// @vitest-environment happy-dom
import * as React from "react";
import { createElement } from "react";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChevronRight } from "lucide-react";
import { ApprovalCalendar } from "../client/src/components/ApprovalCalendar";

// Componente y controles Radix reales. Sólo se aíslan RPC y navegación;
// no se ejecutan HTTP, base de datos, login, seeds ni harness E2E.
type CalendarInput = { year: number; month: number; status: string };
const boundary = vi.hoisted(() => ({
  calendar: vi.fn(),
  upcoming: vi.fn(),
  navigate: vi.fn(),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: { committeeOperatingRules: {
    getApprovalCalendar: { useQuery: (input: CalendarInput) => boundary.calendar(input) },
    getUpcomingDeadlines: { useQuery: (input: { days: number }) => boundary.upcoming(input) },
  } },
}));
vi.mock("wouter", () => ({ useLocation: () => ["/approval-calendar", boundary.navigate] }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 6, 12));
  boundary.calendar.mockImplementation(({ year, month, status }: CalendarInput) => {
    const key = `${year}-${String(month).padStart(2, "0")}-15`;
    const events = [
      { id: 1, operatingRuleId: 101, approverName: "Aprobador pendiente", ruleVersion: "LOCAL-PEND", deadline: `${key}T12:00:00.000Z`, status: "pending", isOverdue: false },
      { id: 2, operatingRuleId: 102, approverName: "Aprobador firmado", ruleVersion: "LOCAL-FIRM", deadline: `${key}T12:00:00.000Z`, status: "signed", isOverdue: false },
    ].filter(event => status === "all" || (status === "completed" ? event.status === "signed" : event.status === status));
    return { data: { events: { [key]: events }, totalEvents: events.length }, isLoading: false };
  });
  boundary.upcoming.mockReturnValue({ data: { deadlines: [], total: 0 } });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mountCalendar(onSelectDocument?: (id: number) => void) {
  const view = render(createElement(React.Fragment, null,
    createElement("header", null,
      createElement("button", { "aria-label": "Abrir administración" }, createElement(ChevronRight)),
      createElement("select", { "aria-label": "Empresa activa" }, createElement("option", null, "Empresa local")),
    ),
    createElement(ApprovalCalendar, { onSelectDocument }),
  ));
  const calendar = within(view.getByRole("region", { name: "Calendario de aprobaciones", exact: true }));
  return { view, calendar };
}

function expectInput(input: CalendarInput) {
  expect(boundary.calendar).toHaveBeenLastCalledWith(input);
}

describe("Calendario: controles accesibles y contratos de estado/fecha", () => {
  it("nombra de manera inequívoca los controles aun con flecha y combobox externos", () => {
    const { view, calendar } = mountCalendar();
    expect(view.getAllByRole("combobox")).toHaveLength(2);
    expect(calendar.getByRole("button", { name: "Mes anterior", exact: true })).toBeVisible();
    expect(calendar.getByRole("button", { name: "Mes siguiente", exact: true })).toBeVisible();
    expect(calendar.getByRole("combobox", { name: "Filtrar aprobaciones por estado", exact: true })).toHaveTextContent("Todos");
    expectInput({ year: 2026, month: 12, status: "all" });
    expect(boundary.upcoming).toHaveBeenLastCalledWith({ days: 7 });
    expect(calendar.getByText("2 aprobaciones programadas este mes")).toBeVisible();
    expect(boundary.navigate).not.toHaveBeenCalled();
  });

  it.each([
    { date: new Date(2026, 11, 6, 12), initial: "diciembre de 2026", next: "enero de 2027", previous: "noviembre de 2026", year: 2026, month: 12, nextYear: 2027, nextMonth: 1, previousYear: 2026, previousMonth: 11 },
    { date: new Date(2026, 0, 6, 12), initial: "enero de 2026", next: "febrero de 2026", previous: "diciembre de 2025", year: 2026, month: 1, nextYear: 2026, nextMonth: 2, previousYear: 2025, previousMonth: 12 },
  ])("navega correctamente desde $initial, incluyendo el cambio de año", scenario => {
    vi.setSystemTime(scenario.date);
    const { calendar } = mountCalendar();
    const title = calendar.getByRole("heading", { level: 2 });
    expect(title).toHaveTextContent(scenario.initial);
    fireEvent.click(calendar.getByRole("button", { name: "Mes siguiente", exact: true }));
    expect(title).toHaveTextContent(scenario.next);
    expectInput({ year: scenario.nextYear, month: scenario.nextMonth, status: "all" });
    fireEvent.click(calendar.getByRole("button", { name: "Mes anterior", exact: true }));
    expect(title).toHaveTextContent(scenario.initial);
    expectInput({ year: scenario.year, month: scenario.month, status: "all" });
    fireEvent.click(calendar.getByRole("button", { name: "Mes anterior", exact: true }));
    expect(title).toHaveTextContent(scenario.previous);
    expectInput({ year: scenario.previousYear, month: scenario.previousMonth, status: "all" });
    fireEvent.click(calendar.getByRole("button", { name: "Hoy", exact: true }));
    expect(title).toHaveTextContent(scenario.initial);
    expectInput({ year: scenario.year, month: scenario.month, status: "all" });
  });

  it("filtra Completados y restaura Todos mediante el Select real sin perder el contrato RPC", async () => {
    const { calendar } = mountCalendar();
    const filter = calendar.getByRole("combobox", { name: "Filtrar aprobaciones por estado", exact: true });
    const pendingTitle = "Aprobador pendiente - LOCAL-PEND";
    const signedTitle = "Aprobador firmado - LOCAL-FIRM";
    expect(calendar.getByTitle(pendingTitle)).toBeVisible();
    expect(calendar.getByTitle(signedTitle)).toBeVisible();
    fireEvent.keyDown(filter, { key: "ArrowDown" });
    const statuses = within(await within(document.body).findByRole("listbox", { name: "Estados de aprobación", exact: true }));
    fireEvent.click(statuses.getByRole("option", { name: "Completados", exact: true }));
    expectInput({ year: 2026, month: 12, status: "completed" });
    expect(calendar.getByText("1 aprobaciones programadas este mes")).toBeVisible();
    expect(calendar.queryByTitle(pendingTitle)).toBeNull();
    expect(calendar.getByTitle(signedTitle)).toBeVisible();
    fireEvent.keyDown(filter, { key: "ArrowDown" });
    const reopened = within(await within(document.body).findByRole("listbox", { name: "Estados de aprobación", exact: true }));
    fireEvent.click(reopened.getByRole("option", { name: "Todos", exact: true }));
    expectInput({ year: 2026, month: 12, status: "all" });
    expect(calendar.getByText("2 aprobaciones programadas este mes")).toBeVisible();
    expect(calendar.getByTitle(pendingTitle)).toBeVisible();
    expect(calendar.getByTitle(signedTitle)).toBeVisible();
  });

  it("conserva cada evento en el día devuelto por RPC", () => {
    const { calendar } = mountCalendar();
    for (const title of ["Aprobador pendiente - LOCAL-PEND", "Aprobador firmado - LOCAL-FIRM"]) {
      const event = calendar.getByTitle(title);
      expect(event.parentElement?.parentElement?.firstElementChild).toHaveTextContent(/^15$/);
    }
  });

  it("mantiene la navegación al documento seleccionado", () => {
    const { calendar } = mountCalendar();
    fireEvent.click(calendar.getByTitle("Aprobador pendiente - LOCAL-PEND"));
    expect(boundary.navigate).toHaveBeenCalledTimes(1);
    expect(boundary.navigate).toHaveBeenCalledWith("/committee-operating-rules?id=101");
  });

  it("prioriza el callback real del documento cuando se proporciona", () => {
    const select = vi.fn();
    const { calendar } = mountCalendar(select);
    fireEvent.click(calendar.getByTitle("Aprobador firmado - LOCAL-FIRM"));
    expect(select).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenCalledWith(102);
    expect(boundary.navigate).not.toHaveBeenCalled();
  });
});
