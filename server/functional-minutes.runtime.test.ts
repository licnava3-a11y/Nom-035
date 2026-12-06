// @vitest-environment happy-dom
import * as React from "react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getTableColumns, getTableName, type SQL } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import type { TrpcContext } from "./_core/context";
import {
  committeeMinutes, committeeMinuteAttendees, committeeMinuteAgendaItems,
  committeeMinuteAgreements, committeeMinuteHistory,
} from "../drizzle/schema";
import { committeeMinutesRouter } from "./routers/committeeMinutes";
import CommitteeMinutesManagement from "../client/src/pages/CommitteeMinutesManagement";

// Unit/runtime only: real router/validation/permissions, React and Radix controls.
// DB and tRPC hooks are local boundaries, never an E2E replacement or network call.
const harness = vi.hoisted(() => ({
  db: undefined as any,
  minutes: [] as any[],
  detail: undefined as any,
  refetch: vi.fn(),
  fetchDetail: vi.fn(),
  create: vi.fn(), update: vi.fn(), remove: vi.fn(), publish: vi.fn(),
  deletePending: false,
  deleteOptions: undefined as any,
}));
vi.mock("./db", () => ({ getDb: async () => harness.db }));
vi.mock("@/hooks/usePermissions", () => ({ usePermissions: () => ({
  hasPermission: () => true, hasAllPermissions: () => true, hasAnyPermission: () => true,
}) }));
vi.mock("@/components/SignatureCanvas", () => ({ default: () => null }));
vi.mock("@/components/FileUpload", () => ({ default: () => null }));
vi.mock("@/lib/trpc", () => {
  const inertMutation = { useMutation: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }) };
  return { trpc: {
    useUtils: () => ({ committeeMinutes: { getById: { fetch: harness.fetchDetail } } }),
    committeeMinutes: {
      list: { useQuery: () => ({ data: { minutes: harness.minutes }, refetch: harness.refetch }) },
      create: { useMutation: () => ({ mutate: harness.create, isPending: false }) },
      update: { useMutation: () => ({ mutate: harness.update, isPending: false }) },
      delete: { useMutation: (options: unknown) => {
        harness.deleteOptions = options;
        return { mutateAsync: harness.remove, isPending: harness.deletePending };
      } },
      publish: { useMutation: () => ({ mutate: harness.publish, isPending: false }) },
      uploadSignature: inertMutation,
    },
    compliance: { generateCommitteeMinutesPDF: inertMutation },
  } };
});

const baseMinute = {
  id: 71, folio: "MC-910001/2026", sessionNumber: 910001,
  meetingDate: new Date("2026-12-06T00:00:00.000Z"), meetingTime: "09:00",
  meetingPlace: "E2E Sala Confirmación", meetingType: "ordinaria", status: "borrador",
  objective: "Objetivo que no se debe perder", results: "Resultados conservados",
  groupPhotoUrl: null, groupPhotoKey: null, attendanceListUrl: null, attendanceListKey: null,
  pdfUrl: null, pdfKey: null, qrCode: null, version: 1, createdBy: 7,
  createdAt: new Date("2026-12-06T08:00:00Z"), updatedAt: new Date("2026-12-06T08:00:00Z"), finalizedAt: null,
};
const tables = [committeeMinutes, committeeMinuteAttendees, committeeMinuteAgendaItems, committeeMinuteAgreements, committeeMinuteHistory];
const dialect = new MySqlDialect();
type Row = Record<string, any>;
function localDatabase() {
  const rows = new Map(tables.map(table => [getTableName(table), [] as Row[]]));
  const writes: Array<{ kind: string; table: string; values?: any }> = [];
  const match = (table: any, condition?: SQL) => {
    if (!condition) return () => true;
    const query = dialect.sqlToQuery(condition);
    const columns = getTableColumns(table) as Record<string, { name: string }>;
    const columnName = query.sql.match(/`[^`]+`\.`([^`]+)`\s*=\s*\?/)?.[1];
    const key = Object.keys(columns).find(key => columns[key].name === columnName);
    if (!key) throw new Error(`Unsupported local DB predicate: ${query.sql}`);
    return (row: Row) => row[key] === query.params[0];
  };
  const validate = (table: any, values: Row) => {
    for (const key of Object.keys(values)) {
      if (!(key in getTableColumns(table))) throw new Error(`Non-schema field: ${getTableName(table)}.${key}`);
    }
  };
  const db = {
    select: () => ({ from: (table: any) => {
      let condition: SQL | undefined;
      let limit = Infinity;
      let offset = 0;
      const query: any = {
        where: (value: SQL) => { condition = value; return query; },
        orderBy: () => query,
        limit: (value: number) => { limit = value; return query; },
        offset: (value: number) => { offset = value; return query; },
        then: (resolve: any, reject: any) => Promise.resolve(
          rows.get(getTableName(table))!.filter(match(table, condition)).slice(offset, offset + limit).map(row => ({ ...row })),
        ).then(resolve, reject),
      };
      return query;
    } }),
    insert: (table: any) => ({ values: (value: Row | Row[]) => {
      const values = Array.isArray(value) ? value : [value];
      values.forEach(row => validate(table, row));
      let inserted: Row[] | undefined;
      const execute = () => {
        if (inserted) return inserted;
        writes.push({ kind: "insert", table: getTableName(table), values });
        inserted = values.map((row, index) => ({ id: 500 + index, ...row }));
        rows.get(getTableName(table))!.push(...inserted);
        return inserted;
      };
      return {
        $returningId: async () => execute().map(row => ({ id: row.id })),
        then: (resolve: any, reject: any) => Promise.resolve().then(execute).then(resolve, reject),
      };
    } }),
    update: (table: any) => ({ set: (values: Row) => ({ where: async (condition: SQL) => {
      validate(table, values);
      writes.push({ kind: "update", table: getTableName(table), values });
      rows.get(getTableName(table))!.filter(match(table, condition)).forEach(row => Object.assign(row, values));
    } }) }),
    delete: (table: any) => ({ where: async (condition: SQL) => {
      writes.push({ kind: "delete", table: getTableName(table) });
      const selected = match(table, condition);
      rows.set(getTableName(table), rows.get(getTableName(table))!.filter(row => !selected(row)));
    } }),
  };
  return { db, rows, writes };
}
function caller() {
  return committeeMinutesRouter.createCaller({ user: { id: 7, role: "admin" }, req: {}, res: {} } as TrpcContext);
}
function validInput() {
  return { numeroSesion: "910001", tipoReunion: "ordinaria" as const, fecha: "2026-12-06", hora: "09:00", lugar: "E2E Sala Confirmación", status: "borrador" as const, attendees: [], agendaItems: [], agreements: [] };
}
function detail() {
  return {
    minute: { ...baseMinute, desarrollo: "Desarrollo conservado", observaciones: "Observaciones conservadas" },
    attendees: [{ id: 801, minuteId: 71, name: "Persona runtime", position: "Secretaría", role: "secretario", attended: false,
      userId: 19, photoUrl: "https://local.invalid/photo", signatureUrl: "https://local.invalid/signature" }],
    agendaItems: [{ id: 802, minuteId: 71, orderIndex: 1, topic: "Tema existente", description: "Descripción existente", presenter: "Persona runtime", duration: 20 }],
    agreements: [{ id: 803, minuteId: 71, agreementNumber: "AC-042", description: "Acuerdo existente", responsibleName: "Persona runtime",
      responsibleUserId: 19, dueDate: new Date("2026-12-20T00:00:00Z"), status: "completado", priority: "alta", notes: "Notas que deben sobrevivir" }],
    history: [],
  };
}
function card(place = baseMinute.meetingPlace) {
  return [...document.querySelectorAll<HTMLElement>('[data-slot="card"]')].filter(element => element.querySelector("h3") && element.textContent?.includes(place)).at(-1)!;
}
async function openDelete() {
  await userEvent.click(within(card()).getByRole("button", { name: `Eliminar minuta ${baseMinute.folio}` }));
  return screen.getByRole("alertdialog", { name: "¿Eliminar minuta?" });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  vi.stubGlobal("alert", vi.fn());
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network prohibited in minutes runtime tests"); }));
  harness.minutes = [{ ...baseMinute }];
  harness.detail = detail();
  harness.fetchDetail.mockImplementation(async () => harness.detail);
  harness.deletePending = false;
  harness.remove.mockResolvedValue({ success: true });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("Minutas: contrato API/schema sin DB real", () => {
  it("mantiene list en campos ingleses y estados válidos de una fila representativa", async () => {
    expect(vi.isMockFunction(globalThis.fetch)).toBe(true);
    const local = localDatabase(); harness.db = local.db;
    local.rows.get("committee_minutes")!.push({ ...baseMinute });
    const result = await caller().list({ status: "all" });
    expect(result.minutes[0]).toMatchObject({ sessionNumber: 910001, meetingPlace: baseMinute.meetingPlace, status: "borrador" });
    expect(result.minutes[0]).not.toHaveProperty("numeroSesion");
    expect(local.writes).toEqual([]);
  });

  it.each([
    { status: "draft" }, { tipoReunion: "reunion_ordinaria" }, { numeroSesion: "S-001" },
    { fecha: "2026-02-30" }, { hora: "25:00" },
  ])("rechaza entrada incompatible antes de escribir %j", async invalid => {
    const local = localDatabase(); harness.db = local.db;
    await expect(caller().create({ ...validInput(), ...invalid } as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(local.writes).toEqual([]);
  });

  it("crea usando sólo columnas reales y conserva texto, cargo/rol/asistencia, agenda y acuerdos", async () => {
    const local = localDatabase(); harness.db = local.db;
    const result = await caller().create({ ...validInput(), desarrollo: "Narración", observaciones: "Notas", objective: "Objetivo", results: "Resultados",
      attendees: [{ nombre: "Persona", cargo: "Cargo", rolComite: "secretario", asistencia: "ausente", signatureUrl: "https://local.invalid/sign" }],
      agendaItems: [{ orden: 1, tema: "Tema", descripcion: "Detalle", presenter: "Persona", duration: 20 }],
      agreements: [{ numero: 1, descripcion: "Acuerdo", responsable: "Persona", fechaCompromiso: "2026-12-20", estado: "pendiente", priority: "alta" }],
    });
    expect(result.success).toBe(true);
    expect(local.rows.get("committee_minutes")![0]).toMatchObject({ sessionNumber: 910001, meetingType: "ordinaria", status: "borrador", objective: "Objetivo", results: "Resultados" });
    expect(local.rows.get("committee_minute_attendees")![0]).toMatchObject({ role: "secretario", attended: false });
    expect(local.rows.get("committee_minute_agenda_items")![0]).toMatchObject({ presenter: "Persona", duration: 20 });
    expect(local.rows.get("committee_minute_agreements")![0]).toMatchObject({ dueDate: new Date("2026-12-20"), priority: "alta" });
    expect(local.rows.get("committee_minute_history")![0].snapshot).toEqual({ desarrollo: "Narración", observaciones: "Notas" });
  });

  it("actualización parcial no borra relaciones y escribe sessionNumber/meetingPlace/meetingDate reales", async () => {
    const local = localDatabase(); harness.db = local.db;
    local.rows.get("committee_minutes")!.push({ ...baseMinute });
    local.rows.get("committee_minute_attendees")!.push(...detail().attendees);
    local.rows.get("committee_minute_history")!.push({ id: 1, minuteId: 71, snapshot: { desarrollo: "Texto anterior", observaciones: "Nota anterior" } });
    await caller().update({ id: 71, numeroSesion: "910005", lugar: "Otra sala", fecha: "2026-12-07", hora: "10:30", tipoReunion: "seguimiento" });
    expect(local.rows.get("committee_minutes")![0]).toMatchObject({ sessionNumber: 910005, meetingPlace: "Otra sala", meetingDate: new Date("2026-12-07"), meetingTime: "10:30", meetingType: "seguimiento", status: "borrador" });
    expect(local.rows.get("committee_minute_attendees")).toEqual(detail().attendees);
    expect(local.writes.filter(write => write.kind === "delete")).toEqual([]);
    expect(local.rows.get("committee_minute_history")!.at(-1).snapshot).toEqual({ desarrollo: "Texto anterior", observaciones: "Nota anterior" });
  });

  it("getById devuelve narrativa persistida y datos relacionales originales", async () => {
    const local = localDatabase(); harness.db = local.db;
    local.rows.get("committee_minutes")!.push({ ...baseMinute });
    local.rows.get("committee_minute_attendees")!.push(...detail().attendees);
    local.rows.get("committee_minute_history")!.push({ id: 1, minuteId: 71, snapshot: { desarrollo: "Texto", observaciones: "Nota" } });
    expect(await caller().getById({ id: 71 })).toMatchObject({ minute: { sessionNumber: 910001, desarrollo: "Texto", observaciones: "Nota" }, attendees: detail().attendees });
  });

  it("editar relaciones conserva firmas/fotos/FKs/notas/estado sin columnas inventadas", async () => {
    const local = localDatabase(); harness.db = local.db;
    local.rows.get("committee_minutes")!.push({ ...baseMinute });
    local.rows.get("committee_minute_attendees")!.push(...detail().attendees);
    local.rows.get("committee_minute_agenda_items")!.push(...detail().agendaItems);
    local.rows.get("committee_minute_agreements")!.push(...detail().agreements);
    await caller().update({ id: 71,
      attendees: [{ id: 801, nombre: "Nombre editado", cargo: "Secretaría", rolComite: "secretario", asistencia: "ausente" }],
      agendaItems: [{ id: 802, orden: 1, tema: "Tema editado" }],
      agreements: [{ id: 803, numero: "AC-042", descripcion: "Acuerdo editado", responsable: "Persona runtime", fechaCompromiso: "2026-12-20", estado: "completado" }],
    });
    expect(local.rows.get("committee_minute_attendees")![0]).toMatchObject({ id: 801, name: "Nombre editado", userId: 19, photoUrl: "https://local.invalid/photo", signatureUrl: "https://local.invalid/signature", attended: false });
    expect(local.rows.get("committee_minute_agenda_items")![0]).toMatchObject({ presenter: "Persona runtime", duration: 20 });
    expect(local.rows.get("committee_minute_agreements")![0]).toMatchObject({ agreementNumber: "AC-042", responsibleUserId: 19, notes: "Notas que deben sobrevivir", status: "completado", priority: "alta" });
  });

  it("elimina dependencias antes de la minuta sin afectar una segunda minuta", async () => {
    const local = localDatabase(); harness.db = local.db;
    local.rows.get("committee_minutes")!.push({ ...baseMinute }, { ...baseMinute, id: 72 });
    for (const name of ["committee_minute_attendees", "committee_minute_agenda_items", "committee_minute_agreements", "committee_minute_history"]) {
      local.rows.get(name)!.push({ id: 1, minuteId: 71 }, { id: 2, minuteId: 72 });
    }
    await expect(caller().delete({ id: 71 })).resolves.toMatchObject({ success: true });
    expect(local.writes.map(write => write.table)).toEqual(["committee_minute_attendees", "committee_minute_agenda_items", "committee_minute_agreements", "committee_minute_history", "committee_minutes"]);
    expect(local.rows.get("committee_minutes")!.map(row => row.id)).toEqual([72]);
    expect(local.rows.get("committee_minute_attendees")).toEqual([{ id: 2, minuteId: 72 }]);
  });

  it("publicar escribe finalizada y conserva todo el snapshot de historia", async () => {
    const local = localDatabase(); harness.db = local.db;
    local.rows.get("committee_minutes")!.push({ ...baseMinute });
    const snapshot = { desarrollo: "Texto", observaciones: "Nota", preservedMetadata: { retained: true } };
    local.rows.get("committee_minute_history")!.push({ id: 1, minuteId: 71, snapshot });
    await caller().publish({ id: 71 });
    expect(local.rows.get("committee_minutes")![0].status).toBe("finalizada");
    expect(local.rows.get("committee_minute_history")!.at(-1).snapshot).toEqual(snapshot);
  });
});

describe("Minutas: render y confirmaciones reales Radix", () => {
  it("muestra campos de filas DB y etiquetas exactas de los tres estados legales", () => {
    harness.minutes.push({ ...baseMinute, id: 72, status: "finalizada", meetingPlace: "Sala Finalizada" }, { ...baseMinute, id: 73, status: "archivada", meetingPlace: "Sala Archivada" });
    render(createElement(CommitteeMinutesManagement));
    expect(card()).toHaveTextContent("910001 - ordinaria");
    expect(card()).toHaveTextContent("2026-12-06 a las 09:00");
    expect(within(card()).getByText("Borrador")).toBeVisible();
    expect(within(card("Sala Finalizada")).getByText("Finalizada")).toBeVisible();
    expect(within(card("Sala Archivada")).getByText("Archivada")).toBeVisible();
    expect(within(card("Sala Finalizada")).queryByRole("button", { name: /Eliminar minuta/ })).toBeNull();
    expect(within(card("Sala Archivada")).queryByRole("button", { name: /Editar minuta/ })).toBeNull();
  });

  it("abrir/cancelar eliminación preserva fila, no muta y restaura foco", async () => {
    render(createElement(CommitteeMinutesManagement));
    const dialog = await openDelete();
    expect(dialog).toHaveAttribute("aria-labelledby");
    expect(dialog).toHaveAttribute("aria-describedby");
    expect(document.getElementById(dialog.getAttribute("aria-labelledby")!)).toHaveTextContent("¿Eliminar minuta?");
    expect(document.getElementById(dialog.getAttribute("aria-describedby")!)).toHaveTextContent("Se eliminarán todos los acuerdos, asistentes y firmas asociadas");
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Cancelar" })).toHaveFocus());
    expect(harness.remove).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(card()).toBeVisible();
    expect(harness.remove).not.toHaveBeenCalled();
    await waitFor(() => expect(within(card()).getByRole("button", { name: /Eliminar minuta/ })).toHaveFocus());
  });

  it("Tab/Shift+Tab quedan atrapados y Escape sólo cierra, sin eliminar", async () => {
    render(createElement(CommitteeMinutesManagement));
    const dialog = await openDelete();
    for (let index = 0; index < 5; index += 1) {
      await userEvent.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    await userEvent.tab({ shift: true });
    expect(dialog.contains(document.activeElement)).toBe(true);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(harness.remove).not.toHaveBeenCalled();
    expect(card()).toBeVisible();
  });

  it("confirmar elimina sólo el ID elegido; error conserva contexto y permite cancelar", async () => {
    harness.remove.mockRejectedValueOnce(new Error("Fallo local"));
    render(createElement(CommitteeMinutesManagement));
    const dialog = await openDelete();
    await userEvent.click(within(dialog).getByRole("button", { name: "Eliminar", exact: true }));
    expect(harness.remove).toHaveBeenCalledTimes(1);
    expect(harness.remove).toHaveBeenCalledWith({ id: 71 });
    expect(screen.getByRole("alertdialog")).toHaveTextContent(baseMinute.meetingPlace);
    expect(card()).toBeVisible();
    await userEvent.click(within(dialog).getByRole("button", { name: "Eliminar", exact: true }));
    expect(harness.remove).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("eliminación pendiente bloquea doble click y Escape hasta que finalice", async () => {
    let resolveDelete!: (value: unknown) => void;
    harness.remove.mockImplementation(() => new Promise(resolve => { resolveDelete = resolve; }));
    const view = render(createElement(CommitteeMinutesManagement));
    const dialog = await openDelete();
    await userEvent.click(within(dialog).getByRole("button", { name: "Eliminar", exact: true }));
    harness.deletePending = true;
    view.rerender(createElement(CommitteeMinutesManagement));
    expect(within(dialog).getByRole("button", { name: "Cancelar" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Eliminando..." })).toBeDisabled();
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("alertdialog")).toBeVisible();
    await userEvent.click(within(dialog).getByRole("button", { name: "Eliminando..." }));
    expect(harness.remove).toHaveBeenCalledTimes(1);
    await act(async () => resolveDelete({ success: true }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("confirmar éxito invoca mutación y refetch; la fila desaparece al llegar datos actualizados", async () => {
    harness.remove.mockImplementation(async (input: { id: number }) => {
      harness.minutes = harness.minutes.filter(minute => minute.id !== input.id);
      harness.deleteOptions.onSuccess();
      return { success: true };
    });
    const view = render(createElement(CommitteeMinutesManagement));
    const dialog = await openDelete();
    await userEvent.click(within(dialog).getByRole("button", { name: "Eliminar", exact: true }));
    expect(harness.remove).toHaveBeenCalledTimes(1);
    expect(harness.remove).toHaveBeenCalledWith({ id: 71 });
    expect(harness.refetch).toHaveBeenCalledOnce();
    expect(alert).toHaveBeenCalledWith("Minuta eliminada exitosamente");
    view.rerender(createElement(CommitteeMinutesManagement));
    expect(screen.queryByText(/E2E Sala Confirmación/)).toBeNull();
  });

  it("editar carga detalles reales y cancelar conserva todos los datos hasta descartar explícitamente", async () => {
    render(createElement(CommitteeMinutesManagement));
    await userEvent.click(within(card()).getByRole("button", { name: /Editar minuta/ }));
    await waitFor(() => expect(screen.getByLabelText("Lugar")).toHaveValue(baseMinute.meetingPlace));
    expect(harness.fetchDetail).toHaveBeenCalledTimes(1);
    expect(harness.fetchDetail).toHaveBeenCalledWith({ id: 71 });
    expect(screen.getByLabelText("Número de Sesión")).toHaveValue(910001);
    expect(screen.getByLabelText("Fecha")).toHaveValue("2026-12-06");
    expect(screen.getByLabelText("Desarrollo de la Reunión")).toHaveValue("Desarrollo conservado");
    expect(screen.getAllByDisplayValue("Persona runtime")).toHaveLength(3);
    await userEvent.clear(screen.getByLabelText("Lugar"));
    await userEvent.type(screen.getByLabelText("Lugar"), "Edición sin guardar");
    await userEvent.click(screen.getAllByRole("button", { name: "Cancelar", exact: true })[0]);
    const discard = screen.getByRole("alertdialog", { name: "¿Descartar cambios?" });
    await userEvent.click(within(discard).getByRole("button", { name: "Cancelar", exact: true }));
    expect(screen.getByLabelText("Lugar")).toHaveValue("Edición sin guardar");
    expect(harness.update).not.toHaveBeenCalled();
    expect(harness.create).not.toHaveBeenCalled();
    await userEvent.click(screen.getAllByRole("button", { name: "Cancelar", exact: true })[0]);
    await userEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Descartar" }));
    expect(screen.queryByLabelText("Lugar")).toBeNull();
    expect(card()).toBeVisible();
  });

  it("submit de edición reenvía los valores y estados existentes, no arrays vacíos ni pendiente forzado", async () => {
    render(createElement(CommitteeMinutesManagement));
    await userEvent.click(within(card()).getByRole("button", { name: /Editar minuta/ }));
    await waitFor(() => expect(screen.getByLabelText("Lugar")).toHaveValue(baseMinute.meetingPlace));
    await act(async () => fireEvent.submit(screen.getByLabelText("Lugar").closest("form")!));
    expect(harness.update).toHaveBeenCalledOnce();
    expect(harness.update.mock.calls[0][0]).toMatchObject({ id: 71, numeroSesion: "910001", tipoReunion: "ordinaria", fecha: "2026-12-06", status: "borrador", objective: baseMinute.objective, results: baseMinute.results,
      attendees: [{ id: 801, nombre: "Persona runtime", rolComite: "secretario", asistencia: "ausente", signatureUrl: "https://local.invalid/signature" }],
      agendaItems: [{ id: 802, tema: "Tema existente", presenter: "Persona runtime", duration: 20 }],
      agreements: [{ id: 803, numero: "AC-042", estado: "completado", priority: "alta", fechaCompromiso: "2026-12-20" }],
    });
  });
});
