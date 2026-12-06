// @vitest-environment node
import { MySqlDialect } from "drizzle-orm/mysql-core";
import type { SQL } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { digitalCertificatesRouter } from "./routers/digitalCertificates";
import type { TrpcContext } from "./_core/context";

// Unit DB boundary only: real router, auth/permission middleware and Drizzle SQL.
// No appRouter import, database connection, HTTP, storage, uploads or secrets.
const dbBoundary = vi.hoisted(() => ({ getDb: vi.fn(), storagePut: vi.fn() }));
vi.mock("./db.js", () => ({ getDb: dbBoundary.getDb }));
vi.mock("./storage.js", () => ({ storagePut: dbBoundary.storagePut }));

const dialect = new MySqlDialect();
let selected: { sql: string; params: unknown[] };
let deleted: { sql: string; params: unknown[] } | undefined;
let removedIds: number[];
let deleteCall: ReturnType<typeof vi.fn>;
let records: Array<{ id: number; userId: number; certificateName: string }>;
let database: Record<string, unknown>;

function caller(role = "admin", userId = 7, customPermissions: Record<string, boolean> | null = null) {
  return digitalCertificatesRouter.createCaller({
    user: { id: userId, role, customPermissions },
    req: {},
    res: {},
  } as TrpcContext);
}

beforeEach(() => {
  vi.clearAllMocks();
  removedIds = [];
  deleted = undefined;
  records = [
    { id: 21, userId: 7, certificateName: "Certificado local propio" },
    { id: 22, userId: 8, certificateName: "Certificado local de otro usuario" },
  ];
  deleteCall = vi.fn(() => ({
    where: vi.fn(async (condition: SQL) => {
      deleted = dialect.sqlToQuery(condition);
      const [id, userId] = deleted.params;
      const found = records.find(record => record.id === id && record.userId === userId);
      if (found) {
        removedIds.push(found.id);
        records = records.filter(record => record !== found);
      }
      return [{ affectedRows: found ? 1 : 0 }];
    }),
  }));
  database = {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn((condition: SQL) => {
          selected = dialect.sqlToQuery(condition);
          const [id, userId] = selected.params;
          const matches = records.filter(record => record.id === id && record.userId === userId);
          return { limit: vi.fn(async () => matches) };
        }),
      })),
    })),
    delete: deleteCall,
  };
  dbBoundary.getDb.mockResolvedValue(database);
});

describe("digitalCertificates.delete runtime: owner + effective can_delete", () => {
  it("deletes only the owner's metadata using owner in both lookup and DELETE", async () => {
    await expect(caller().delete({ id: 21 })).resolves.toEqual({
      success: true,
      message: "Certificado eliminado exitosamente",
    });
    expect(selected.params).toEqual([21, 7]);
    expect(selected.sql).toContain("`digital_certificates`.`user_id` = ?");
    expect(deleted!.params).toEqual([21, 7]);
    expect(deleted!.sql).toContain("`digital_certificates`.`id` = ?");
    expect(deleted!.sql).toContain("`digital_certificates`.`user_id` = ?");
    expect(removedIds).toEqual([21]);
    expect(records).toEqual([{ id: 22, userId: 8, certificateName: "Certificado local de otro usuario" }]);
    expect(dbBoundary.storagePut).not.toHaveBeenCalled();
  });

  it.each([22, 999])("cannot delete foreign or absent metadata (id=%i), even as admin", async id => {
    await expect(caller().delete({ id })).rejects.toThrow("Certificado no encontrado o no autorizado");
    expect(deleteCall).not.toHaveBeenCalled();
    expect(removedIds).toEqual([]);
    expect(records).toHaveLength(2);
    expect(dbBoundary.storagePut).not.toHaveBeenCalled();
  });

  it.each(["student", "instructor", "committee", "user"])("rejects %s without can_delete before DB access", async role => {
    await expect(caller(role).delete({ id: 21 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(dbBoundary.getDb).not.toHaveBeenCalled();
    expect(deleteCall).not.toHaveBeenCalled();
  });

  it("rejects anonymous callers before DB access", async () => {
    const anonymous = digitalCertificatesRouter.createCaller({ user: null, req: {}, res: {} } as TrpcContext);
    await expect(anonymous.delete({ id: 21 })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(dbBoundary.getDb).not.toHaveBeenCalled();
    expect(deleteCall).not.toHaveBeenCalled();
  });

  it("respects an explicit denial over the admin role", async () => {
    await expect(caller("admin", 7, { can_delete: false }).delete({ id: 21 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(dbBoundary.getDb).not.toHaveBeenCalled();
  });

  it("permits the owner's explicit custom grant but never bypasses ownership", async () => {
    await expect(caller("student", 7, { can_delete: true }).delete({ id: 22 })).rejects.toThrow("Certificado no encontrado o no autorizado");
    expect(deleteCall).not.toHaveBeenCalled();
    await expect(caller("student", 7, { can_delete: true }).delete({ id: 21 })).resolves.toMatchObject({ success: true });
    expect(removedIds).toEqual([21]);
  });

  it("fails closed when DB is unavailable without calling storage", async () => {
    dbBoundary.getDb.mockResolvedValue(null);
    await expect(caller().delete({ id: 21 })).rejects.toThrow("Database not available");
    expect(deleteCall).not.toHaveBeenCalled();
    expect(dbBoundary.storagePut).not.toHaveBeenCalled();
  });
});
