// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import type { Pool } from "mysql2/promise";
import type { TrpcContext } from "./_core/context";
import { committeeMinutesRouter } from "./routers/committeeMinutes";

// Unit/runtime only. Router, protectedProcedure, requireDelete, normalizer and
// Drizzle SQL are real. Only getDb and the MySQL client's query are local seams.
// No HTTP, authentication SDK, browser, credentials, connection or E2E fixture.
const boundary = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock("./db", () => ({ getDb: boundary.getDb }));

const representative = '{"can_view":true,"can_create":true,"can_edit":true,"can_delete":true,"can_approve":true,"can_export":true}';
const selectedId = 71;
const retainedId = 72;
const dependencies = [
  "committee_minute_attendees",
  "committee_minute_agenda_items",
  "committee_minute_agreements",
  "committee_minute_history",
] as const;
const deleteOrder = [...dependencies, "committee_minutes"];
type LocalRow = { id: number; minute_id?: number };

function driverBoundary() {
  const rows = new Map<string, LocalRow[]>([
    ["committee_minutes", [{ id: selectedId }, { id: retainedId }]],
    ...dependencies.map((table, index): [string, LocalRow[]] => [table, [
      // Deliberately distinct PK/FK values detect accidental deletion by PK.
      { id: 801 + index, minute_id: selectedId },
      { id: selectedId, minute_id: retainedId },
    ]]),
  ]);
  const query = vi.fn(async (options: { sql: string }, params: unknown[]) => {
    const match = /^delete from `(committee_(?:minutes|minute_attendees|minute_agenda_items|minute_agreements|minute_history))` where `\1`\.`(id|minute_id)` = \?$/.exec(options.sql);
    if (!match) throw new Error(`Unexpected driver SQL: ${options.sql}`);
    const [, table, column] = match;
    if (column !== (table === "committee_minutes" ? "id" : "minute_id")) {
      throw new Error(`Incorrect deletion key: ${table}.${column}`);
    }
    if (params.length !== 1 || params[0] !== selectedId) {
      throw new Error(`Incorrect bound deletion ID: ${JSON.stringify(params)}`);
    }
    if (table === "committee_minutes" && dependencies.some(name =>
      rows.get(name)!.some(row => row.minute_id === selectedId),
    )) throw new Error("Parent deletion violates local FK boundary");
    const current = rows.get(table)!;
    const remaining = current.filter(row => row[column as keyof LocalRow] !== params[0]);
    rows.set(table, remaining);
    return [{ affectedRows: current.length - remaining.length }, []];
  });
  const db = drizzle({ query } as unknown as Pool);
  return { db, rows, query };
}

function caller(customPermissions: unknown, role = "admin", anonymous = false) {
  // This cast represents the session runtime boundary: DB JSON may arrive as
  // an encoded string despite the inferred object-only TypeScript declaration.
  const user = anonymous ? null : { id: 7, role, customPermissions };
  return committeeMinutesRouter.createCaller({ user, req: {}, res: {} } as TrpcContext);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network prohibited in minutes delete runtime"); }));
});
afterEach(() => vi.unstubAllGlobals());

function expectSelectedDeleted(local: ReturnType<typeof driverBoundary>) {
  expect(local.query).toHaveBeenCalledTimes(5);
  expect(local.query.mock.calls.map(([options]) => options.sql)).toEqual(deleteOrder.map(table =>
    `delete from \`${table}\` where \`${table}\`.\`${table === "committee_minutes" ? "id" : "minute_id"}\` = ?`,
  ));
  for (const [, params] of local.query.mock.calls) expect(params).toEqual([selectedId]);
  expect(local.rows.get("committee_minutes")).toEqual([{ id: retainedId }]);
  for (const table of dependencies) {
    expect(local.rows.get(table)).toEqual([{ id: selectedId, minute_id: retainedId }]);
  }
}

describe("committeeMinutes.delete: middleware real + SQL real, driver local sin DB", () => {
  it.each([
    { name: "JSON serializado representativo", permissions: representative, role: "admin" },
    { name: "objeto equivalente", permissions: JSON.parse(representative), role: "admin" },
    { name: "grant JSON explícito sin privilegio base", permissions: '{"can_delete":true}', role: "student" },
    { name: "grant objeto explícito sin privilegio base", permissions: { can_delete: true }, role: "student" },
    { name: "null conserva rol", permissions: null, role: "admin" },
    { name: "undefined conserva rol", permissions: undefined, role: "admin" },
    { name: "JSON null conserva rol", permissions: "null", role: "admin" },
    { name: "objeto vacío conserva rol", permissions: {}, role: "admin" },
    { name: "JSON vacío conserva rol", permissions: "{}", role: "admin" },
  ])("$name elimina sólo la minuta elegida y sus cuatro relaciones", async ({ permissions, role }) => {
    const local = driverBoundary();
    boundary.getDb.mockResolvedValue(local.db);
    await expect(caller(permissions, role).delete({ id: selectedId })).resolves.toEqual({
      success: true, message: "Minuta eliminada exitosamente",
    });
    expect(boundary.getDb).toHaveBeenCalledOnce();
    expectSelectedDeleted(local);
  });

  it.each([
    { name: "deny JSON prevalece sobre admin", permissions: '{"can_delete":false}', role: "admin" },
    { name: "deny objeto prevalece sobre admin", permissions: { can_delete: false }, role: "admin" },
    { name: "JSON malformado", permissions: "{broken", role: "admin" },
    { name: "JSON array", permissions: "[]", role: "admin" },
    { name: "array objeto", permissions: [], role: "admin" },
    { name: "booleano string no se coacciona", permissions: '{"can_delete":"true"}', role: "admin" },
    { name: "objeto booleano string no se coacciona", permissions: { can_delete: "true" }, role: "admin" },
    { name: "JSON doblemente codificado", permissions: JSON.stringify(representative), role: "admin" },
    { name: "clave de prototipo", permissions: '{"__proto__":{"can_delete":true}}', role: "admin" },
    { name: "objeto heredado", permissions: Object.create({ can_delete: true }), role: "admin" },
    { name: "sin grant ni privilegio base", permissions: null, role: "student" },
    { name: "JSON vacío sin privilegio base", permissions: "{}", role: "user" },
    { name: "rol desconocido", permissions: null, role: "constructor" },
  ])("$name deniega antes de getDb y no altera ningún registro", async ({ permissions, role }) => {
    const local = driverBoundary();
    boundary.getDb.mockResolvedValue(local.db);
    const before = structuredClone(local.rows);
    await expect(caller(permissions, role).delete({ id: selectedId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(boundary.getDb).not.toHaveBeenCalled();
    expect(local.query).not.toHaveBeenCalled();
    expect(local.rows).toEqual(before);
  });

  it("protectedProcedure rechaza al anónimo aun con un grant JSON", async () => {
    const local = driverBoundary();
    boundary.getDb.mockResolvedValue(local.db);
    await expect(caller(representative, "admin", true).delete({ id: selectedId })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(boundary.getDb).not.toHaveBeenCalled();
    expect(local.query).not.toHaveBeenCalled();
  });

  it("un fallo del driver no devuelve éxito ni continúa borrando relaciones", async () => {
    const local = driverBoundary();
    boundary.getDb.mockResolvedValue(local.db);
    const before = structuredClone(local.rows);
    local.query.mockRejectedValueOnce(new Error("Local driver failure"));
    await expect(caller(representative).delete({ id: selectedId })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(local.query).toHaveBeenCalledOnce();
    expect(local.rows).toEqual(before);
  });

  it("una DB no disponible no se presenta como una eliminación exitosa", async () => {
    boundary.getDb.mockResolvedValue(null);
    await expect(caller(representative).delete({ id: selectedId })).rejects.toThrow("Database not available");
  });
});
