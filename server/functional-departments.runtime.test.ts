// @vitest-environment node
import { createRequire } from "node:module";
import type { DatabaseSync as MemoryDatabase } from "node:sqlite";
import { drizzle } from "drizzle-orm/mysql2";
import type { Pool } from "mysql2/promise";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";
import { departmentsRouter } from "./routers/departments";

// Real tRPC middleware, schema, MySQL SQL generation and Drizzle row decoding.
// Only the mysql2 driver boundary is mocked. Its SELECTs are evaluated against
// ephemeral in-memory SQL tables, not canned employeeCount responses. No URL,
// connection pool, network, production DB, application seed or fixture is used.
const boundary = vi.hoisted(() => ({ getDb: vi.fn(), query: vi.fn(), sendEmail: vi.fn() }));
vi.mock("./db", () => ({ getDb: boundary.getDb }));
vi.mock("./lib/email-sender", () => ({ sendEmail: boundary.sendEmail }));

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
let memory: MemoryDatabase;
const targetId = 71;
const targetName = "E2E Departamento Confirmación";

function addDepartment(id: number, name: string, active = true, createdAt = "2026-12-01 12:00:00") {
  memory.prepare("insert into departments (id, name, code, isActive, createdAt) values (?, ?, ?, ?, ?)")
    .run(id, name, `DEP-${id}`, Number(active), createdAt);
}

function addEmployee(id: number, departmentId: number | null, active = true, userId: number | null = null) {
  memory.prepare("insert into employees (id, firstName, lastName, email, departmentId, isActive, userId) values (?, ?, ?, ?, ?, ?, ?)")
    .run(id, `Empleado ${id}`, "Local", `employee-${id}@example.invalid`, departmentId, Number(active), userId);
}

function caller(role: "admin" | "student" | null = "admin") {
  return departmentsRouter.createCaller({
    user: role ? { id: 7, name: "Local departments user", role } : null,
    req: {}, res: {},
  } as TrpcContext);
}

function queries() {
  return boundary.query.mock.calls.map(([options, params]) => ({
    sql: options.sql as string, params: params as unknown[],
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  // These small local tables retain the actual column names and FK semantics
  // needed by this feature, without changing or migrating application schema.
  memory = new DatabaseSync(":memory:");
  memory.exec(`
    pragma foreign_keys = on;
    create table departments (
      id integer primary key, name text not null unique, description text,
      code text unique, managerId integer, isActive integer not null,
      createdAt text not null, parentId integer references departments(id)
    );
    create table employees (
      id integer primary key, firstName text not null, lastName text not null,
      email text not null unique, departmentId integer references departments(id),
      userId integer unique, isActive integer not null
    );
    create table users (id integer primary key, departamento text);
  `);
  boundary.query.mockImplementation(async (options: { sql: string; rowsAsArray: boolean }, params: unknown[]) => {
    // Reject unexpected writes at the mocked runtime boundary.
    if (!/^select\s/i.test(options.sql)) throw new Error("Only local SELECT evaluation is allowed");
    expect(options.rowsAsArray).toBe(true);
    const statement = memory.prepare(options.sql);
    statement.setReturnArrays(true);
    // mysql2 accepts booleans and can return aggregate counts as strings.
    // Adapt only those driver representations; evaluate SQL/data unchanged.
    const bindings = params.map(value => typeof value === "boolean" ? Number(value) : value);
    const aggregateColumns = statement.columns().map(column => /\bcount\(/i.test(column.name));
    const rows = statement.all(...bindings as Array<string | number | null>) as unknown as unknown[][];
    return [rows.map(row => row.map((value, index) => aggregateColumns[index] ? String(value) : value)), []];
  });
  boundary.getDb.mockResolvedValue(drizzle({ client: { query: boundary.query } as unknown as Pool }));
  addDepartment(targetId, targetName);
  // None of these employee IDs equals its department FK. The broken SQL
  // compared employees.departmentId to employees.id and incorrectly returned 0.
  for (const id of [1001, 1002, 1003, 1004]) addEmployee(id, targetId);
});

afterEach(() => {
  expect(boundary.sendEmail).not.toHaveBeenCalled();
  memory.close();
  vi.restoreAllMocks();
});

describe("departments.list FK count runtime contract", () => {
  it("counts four legitimate employees via departmentId, not the employee primary key", async () => {
    const result = await caller().list({ search: targetName });
    expect(result.data).toHaveLength(1);
    expect(result.data[0]).toMatchObject({ id: targetId, name: targetName, employeeCount: 4 });
    expect(typeof result.data[0].employeeCount).toBe("number");
    expect(result.data[0].createdAt).toBeInstanceOf(Date);
    expect(result.pagination).toEqual({ page: 1, pageSize: 10, total: 1, totalPages: 1 });
    expect(queries()).toHaveLength(2);
    expect(queries()[0].sql).toContain("`employees`.`departmentId` = `departments`.`id`");
    expect(queries()[0].sql).not.toContain("users");
  });

  it("keeps the count when the department is renamed and includes assigned inactive/no-login employees", async () => {
    addEmployee(1005, targetId, false);
    memory.prepare("update departments set name = ? where id = ?").run("Nombre nuevo", targetId);
    const result = await caller().list({ search: "Nombre nuevo" });
    expect(result.data[0].employeeCount).toBe(5);
  });

  it("does not count users by department name/ID or employees assigned elsewhere/unassigned", async () => {
    addDepartment(72, "Departamento vacío");
    addDepartment(73, "Otro departamento");
    addEmployee(73, 73); // Deliberate id/FK collision must not inflate every count.
    addEmployee(1006, null);
    memory.prepare("insert into users (id, departamento) values (?, ?)").run(7, "Departamento vacío");
    memory.prepare("insert into users (id, departamento) values (?, ?)").run(8, "72");
    const result = await caller().list({});
    expect(new Map(result.data.map(item => [item.id, item.employeeCount])))
      .toEqual(new Map([[71, 4], [72, 0], [73, 1]]));
    expect(queries()).toHaveLength(2); // Constant number of driver queries, not N+1.
  });

  it("retains bound search/active filters and department pagination independently of employee cardinality", async () => {
    addDepartment(72, "E2E Departamento segundo", true, "2026-12-02 12:00:00");
    addDepartment(73, "E2E Departamento inactivo", false, "2026-12-03 12:00:00");
    addDepartment(74, "No coincide", true, "2026-12-04 12:00:00");
    addEmployee(1005, 72);
    const result = await caller().list({ search: "E2E Departamento", isActive: true, page: 2, pageSize: 1 });
    expect(result.data.map(item => [item.id, item.employeeCount])).toEqual([[71, 4]]);
    expect(result.pagination).toEqual({ page: 2, pageSize: 1, total: 2, totalPages: 2 });
    const [pageQuery, totalQuery] = queries();
    expect(pageQuery.sql).toContain("`departments`.`name` like ?");
    expect(pageQuery.sql).toContain("`departments`.`isActive` = ?");
    expect(pageQuery.sql).toContain("order by `departments`.`createdAt` desc");
    expect(pageQuery.params).toEqual(["%E2E Departamento%", true, 1, 1]);
    expect(totalQuery.params).toEqual(["%E2E Departamento%", true]);
    expect(queries()).toHaveLength(2);
  });

  it("retains an explicit false active filter", async () => {
    addDepartment(72, "Inactivo", false);
    addEmployee(1005, 72);
    const result = await caller().list({ isActive: false });
    expect(result.data.map(item => [item.id, item.employeeCount])).toEqual([[72, 1]]);
    expect(result.pagination.total).toBe(1);
  });

  it("returns the empty contract and parameterizes hostile search input", async () => {
    const search = "x' OR 1=1 --";
    const result = await caller().list({ search });
    expect(result).toEqual({
      data: [], pagination: { page: 1, pageSize: 10, total: 0, totalPages: 0 },
    });
    for (const query of queries()) {
      expect(query.sql).not.toContain(search);
      expect(query.params).toContain(`%${search}%`);
    }
  });

  it("preserves the filtered total on a page beyond the last result", async () => {
    const result = await caller().list({ search: targetName, page: 2, pageSize: 1 });
    expect(result).toEqual({ data: [], pagination: { page: 2, pageSize: 1, total: 1, totalPages: 1 } });
  });

  it("retains access for authenticated non-admin users", async () => {
    const result = await caller("student").list({ search: targetName });
    expect(result.data[0].employeeCount).toBe(4);
  });

  it("rejects unauthenticated access before touching the database boundary", async () => {
    await expect(caller(null).list({})).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(boundary.getDb).not.toHaveBeenCalled();
    expect(boundary.query).not.toHaveBeenCalled();
  });

  it.each([{ page: 0 }, { pageSize: 0 }, { pageSize: 101 }])("retains input validation for %j", async input => {
    await expect(caller().list(input)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(boundary.getDb).not.toHaveBeenCalled();
    expect(boundary.query).not.toHaveBeenCalled();
  });

  it("does not turn database unavailability into an empty result or a zero count", async () => {
    boundary.getDb.mockResolvedValueOnce(null);
    await expect(caller().list({})).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(boundary.query).not.toHaveBeenCalled();
  });

  it("propagates driver failure instead of reporting a false zero count", async () => {
    boundary.query.mockRejectedValueOnce(new Error("Local driver failure"));
    await expect(caller().list({})).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  });
});

describe("departments.getHierarchy uses the same correlated employee count", () => {
  it("counts assigned employees on parent and child without confusing employee and department IDs", async () => {
    addDepartment(72, "Hijo");
    addDepartment(73, "Vacío");
    memory.prepare("update departments set parentId = ? where id = ?").run(targetId, 72);
    addEmployee(1100, 72);
    addEmployee(1101, 72, false);
    addEmployee(1102, null);
    const result = await caller().getHierarchy();
    const parent = result.find(item => item.id === targetId)!;
    expect(parent.employeeCount).toBe(4);
    expect(parent.children).toEqual([expect.objectContaining({ id: 72, employeeCount: 2, children: [] })]);
    expect(result.find(item => item.id === 73)?.employeeCount).toBe(0);
    expect(queries()).toHaveLength(1);
    expect(queries()[0].sql).toContain("`employees`.`departmentId` = `departments`.`id`");
    expect(typeof parent.children![0].employeeCount).toBe("number");
  });

  it("does not inflate every active department on an employee-ID collision and excludes inactive departments", async () => {
    addDepartment(72, "Colisión");
    addDepartment(73, "Inactivo", false);
    addEmployee(72, 72);
    addEmployee(1100, 73);
    const result = await caller().getHierarchy();
    expect(new Map(result.map(item => [item.id, item.employeeCount])))
      .toEqual(new Map([[targetId, 4], [72, 1]]));
    expect(queries()).toHaveLength(1);
  });
});
