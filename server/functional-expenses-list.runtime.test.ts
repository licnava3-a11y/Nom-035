// @vitest-environment node
import { getTableColumns } from "drizzle-orm";
import superjson from "superjson";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expenseRequests, type ExpenseRequest } from "../drizzle/schema";
import type { TrpcContext } from "./_core/context";

// Local unit driver boundary only. Real router, permission middleware, DB helper,
// SQL construction and Drizzle row mapping. No HTTP/server, socket, DB or secrets.
const driver = vi.hoisted(() => ({ query: vi.fn(), createPool: vi.fn() }));
vi.mock("mysql2/promise", () => ({ default: { createPool: driver.createPool } }));
vi.mock("mysql2", () => ({
  createPool: () => { throw new Error("Real MySQL pools prohibited in expense list unit tests"); },
}));

function expense(overrides: Partial<ExpenseRequest> = {}): ExpenseRequest {
  return {
    id: 731,
    folio: "E2E-GASTO-CONF",
    solicitanteId: 7,
    monto: "100.00",
    moneda: "MXN",
    concepto: "Solicitud sintética de frontera unitaria",
    descripcion: null,
    categoria: "otro",
    fechaSolicitud: new Date("2026-12-05T00:00:00Z"),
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

function driverRows(records: ExpenseRequest[]) {
  // The SQL driver returns ordered arrays, not Drizzle models or API envelopes.
  const columns = Object.keys(getTableColumns(expenseRequests)) as Array<keyof ExpenseRequest>;
  return records.map(record => columns.map(key => {
    const value = record[key];
    return value instanceof Date ? value.toISOString().slice(0, 19).replace("T", " ") : value;
  }));
}

async function caller(role = "admin", customPermissions: unknown = null) {
  const { financialRouter } = await import("./routers/financial");
  const context = {
    user: { id: 7, role, customPermissions },
    req: { headers: { "x-request-id": "synthetic-expenses-list-unit" } },
    res: {},
  } as TrpcContext;
  return { api: financialRouter.createCaller(context), context };
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubEnv("DATABASE_URL", "mysql://unit:unit@127.0.0.1:9/expenses_unit_boundary");
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("HTTP prohibited in expense list unit tests"); }));
  driver.createPool.mockReturnValue({ query: driver.query });
  driver.query.mockResolvedValue([driverRows([expense()]), []]);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("financial.getAllExpenseRequests: real SQL/mapper/router with a synthetic driver", () => {
  it("returns a flat typed array from the actual helper, not a pagination envelope", async () => {
    const { getAllExpenseRequests } = await import("./db");
    const result = await getAllExpenseRequests();
    expect(Array.isArray(result)).toBe(true);
    expect(result).toEqual([expense()]);
    expect(result).not.toHaveProperty("data");
    expect(result).not.toHaveProperty("pagination");
    expect(driver.query).toHaveBeenCalledTimes(1);
    const [query, params] = driver.query.mock.calls[0];
    expect(query.sql).toContain("from `expense_requests`");
    expect(query.sql).not.toMatch(/limit|offset/i);
    expect(query.rowsAsArray).toBe(true);
    expect(params).toEqual([]);
  });

  it("the protected endpoint preserves IDs, folio, DECIMAL string, dates and request correlation", async () => {
    const { api, context } = await caller("admin", { can_view: true });
    const result = await api.getAllExpenseRequests();
    expect(result).toEqual([expense()]);
    expect(typeof result[0].monto).toBe("string");
    expect(result[0].fechaSolicitud).toBeInstanceOf(Date);
    expect(superjson.deserialize(superjson.serialize(result))).toEqual(result);
    expect(context.req.headers["x-request-id"]).toBe("synthetic-expenses-list-unit");
    expect(driver.query).toHaveBeenCalledTimes(1);
  });

  it("keeps every legitimate row and exact cents without inventing or paginating records", async () => {
    const records = [expense(), expense({ id: 732, folio: "UNIT-OTRO", monto: "0.29" }),
      expense({ id: 733, folio: "UNIT-MAX", monto: "99999999.99", moneda: "USD" })];
    driver.query.mockResolvedValue([driverRows(records), []]);
    const { api } = await caller();
    expect(await api.getAllExpenseRequests()).toEqual(records);
  });

  it("returns an empty array only for an empty successful query", async () => {
    driver.query.mockResolvedValue([[], []]);
    const { api } = await caller();
    await expect(api.getAllExpenseRequests()).resolves.toEqual([]);
    expect(driver.query).toHaveBeenCalledTimes(1);
  });

  it("honors an explicit can_view denial before touching the DB driver", async () => {
    const { api } = await caller("admin", { can_view: false });
    await expect(api.getAllExpenseRequests()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(driver.createPool).not.toHaveBeenCalled();
    expect(driver.query).not.toHaveBeenCalled();
  });

  it("honors an explicit can_view grant without changing the role", async () => {
    const { api } = await caller("externo", { can_view: true });
    await expect(api.getAllExpenseRequests()).resolves.toEqual([expense()]);
  });

  it("accepts legitimate driver JSON-string permissions through the real shared middleware", async () => {
    const { api } = await caller("admin", JSON.stringify({
      can_view: true, can_create: true, can_edit: true, can_delete: true,
      can_approve: true, can_export: true,
    }));
    await expect(api.getAllExpenseRequests()).resolves.toEqual([expense()]);
    expect(driver.query).toHaveBeenCalledTimes(1);
  });

  it("honors JSON-string explicit denial before accessing the DB driver", async () => {
    const { api } = await caller("admin", JSON.stringify({ can_view: false }));
    await expect(api.getAllExpenseRequests()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(driver.createPool).not.toHaveBeenCalled();
    expect(driver.query).not.toHaveBeenCalled();
  });

  it("rejects an unknown role before accessing DB", async () => {
    const { api } = await caller("unit-unknown-role");
    await expect(api.getAllExpenseRequests()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(driver.createPool).not.toHaveBeenCalled();
    expect(driver.query).not.toHaveBeenCalled();
  });

  it("rejects anonymous callers before accessing DB", async () => {
    const { financialRouter } = await import("./routers/financial");
    const api = financialRouter.createCaller({ user: null, req: {}, res: {} } as TrpcContext);
    await expect(api.getAllExpenseRequests()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(driver.createPool).not.toHaveBeenCalled();
    expect(driver.query).not.toHaveBeenCalled();
  });

  it("propagates a driver failure as an API error, never an empty array", async () => {
    driver.query.mockRejectedValue(new Error("Synthetic driver failure"));
    const { api } = await caller();
    await expect(api.getAllExpenseRequests()).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(driver.query).toHaveBeenCalledTimes(1);
  });
});
