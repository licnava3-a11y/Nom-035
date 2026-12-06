// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { committeeOperatingRulesRouter } from "./routers/committeeOperatingRules";
import type { TrpcContext } from "./_core/context";
import { emptyOperatingRulesForm, operatingRulesPayload } from "../client/src/lib/operatingRulesForm";

// DB/notification/PDF son límites unitarios locales. Ninguna conexión ni envío externo.
const harness = vi.hoisted(() => ({ getDb: vi.fn(), notify: vi.fn(), pdf: vi.fn() }));
vi.mock("./db", () => ({ getDb: harness.getDb }));
vi.mock("./utils/notifyOperatingRulesChanges", () => ({ notifyOperatingRulesChanges: harness.notify }));
vi.mock("./utils/generateOperatingRulesPDF", () => ({ generateOperatingRulesPDF: harness.pdf }));

function createLocalDb() {
  const tables: Record<string, Array<Record<string, any>>> = {};
  const inserts: Array<{ table: string; row: Record<string, any> }> = [];
  let sequence = 831;
  const dialect = new MySqlDialect();
  const rowsFor = (table: any) => tables[getTableName(table)] ??= [];
  function matches(row: Record<string, any>, condition: any) {
    const query = dialect.sqlToQuery(condition);
    // Todos los WHERE del recorrido usan una FK/ID y opcionalmente status=pending.
    const column = /`[^`]+`\.`([^`]+)`\s*=\s*\?/.exec(query.sql)?.[1];
    const property = column === "operating_rule_id" ? "operatingRuleId" : column;
    const expected = query.params[0];
    return (!property || row[property] === expected) && (!query.sql.includes("'pending'") || row.status === "pending");
  }
  const db = {
    insert: (table: any) => ({ values: async (row: Record<string, any>) => {
      const stored = { ...row, id: ++sequence };
      rowsFor(table).push(stored);
      inserts.push({ table: getTableName(table), row: stored });
      return [{ insertId: stored.id }];
    } }),
    select: () => ({ from: (table: any) => {
      let filter = (_row: any) => true;
      const result = () => rowsFor(table).filter(filter).map(row => ({ ...row }));
      const chain = {
        where: (condition: any) => { filter = row => matches(row, condition); return chain; },
        limit: async (limit: number) => result().slice(0, limit),
        orderBy: () => chain,
        then: (resolve: any, reject: any) => Promise.resolve(result()).then(resolve, reject),
      };
      return chain;
    } }),
    delete: (table: any) => ({ where: async (condition: any) => {
      tables[getTableName(table)] = rowsFor(table).filter(row => !matches(row, condition));
      return [{ affectedRows: 1 }];
    } }),
    update: (table: any) => ({ set: (patch: Record<string, any>) => ({ where: async (condition: any) => {
      for (const row of rowsFor(table)) if (matches(row, condition)) Object.assign(row, patch);
      return [{ affectedRows: 1 }];
    } }) }),
  };
  return { db, tables, inserts };
}

function context(id: number): TrpcContext {
  return {
    user: { id, name: "Persona Runtime", role: "admin", openId: "runtime-only", email: "runtime@example.invalid" },
    req: {}, res: {},
  } as TrpcContext;
}
function validInput() {
  return operatingRulesPayload({
    ...emptyOperatingRulesForm(), version: "RUNTIME", effectiveDate: "2026-12-06",
    objectives: "Establecer procedimientos de prevención de riesgos psicosociales y las responsabilidades del comité.",
    structure: "Estructura local", roles: "Responsabilidades locales", meetingFrequency: "Mensual", quorum: "Mayoría",
    decisionMaking: "Mayoría simple", communication: "Canales internos", caseHandling: "Atención confidencial",
    confidentiality: "Resguardo de información", signatures: "[]",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  harness.notify.mockResolvedValue({ success: true });
});

describe("rules router runtime: creación y firma sin DB real", () => {
  it("crea snapshot, solicita al users.id dinámico y activa con firma persistida del propietario", async () => {
    expect(vi.isMockFunction(harness.getDb)).toBe(true);
    const local = createLocalDb();
    harness.getDb.mockResolvedValue(local.db);
    const userId = 7183; // No coincide con ID de regla, versión, aprobación o membresía.
    const caller = committeeOperatingRulesRouter.createCaller(context(userId));
    const created = await caller.create(validInput());
    expect(created.success).toBe(true);
    expect(created.id).toBe(832);
    const storedRule = local.tables.committee_operating_rules[0];
    expect(storedRule).toMatchObject({ id: created.id, status: "draft", createdBy: userId, objectives: validInput().objectives });
    expect(storedRule.reviewDate).toBeUndefined();
    expect(storedRule.nextReviewDate).toBeUndefined();
    expect(local.tables.committee_operating_rules_versions[0]).toMatchObject({ operatingRuleId: created.id, versionNumber: 1, createdBy: userId });

    await caller.requestApprovals({ operatingRuleId: created.id, approvers: [{ approverId: userId, approverRole: "president", approvalOrder: 1 }] });
    const approval = local.tables.operating_rules_approvals[0];
    expect(approval).toMatchObject({ approverId: userId, operatingRuleId: created.id, status: "pending" });
    expect(approval.id).not.toBe(userId);
    expect(approval.id).not.toBe(created.id);

    const signatureData = "data:image/png;base64,local-runtime-signature";
    const signed = await caller.signApproval({ approvalId: approval.id, signatureData, signatureMethod: "digital_pad" });
    expect(signed).toEqual({ success: true, allApproved: true });
    expect(approval).toMatchObject({ signatureData, status: "signed", signatureMethod: "digital_pad" });
    expect(approval.signedAt).toBeInstanceOf(Date);
    expect(storedRule).toMatchObject({ status: "active", approvedBy: userId });
    expect(storedRule.approvedAt).toBeInstanceOf(Date);
    expect(harness.notify).toHaveBeenLastCalledWith(expect.objectContaining({ type: "approved", operatingRuleId: created.id, changedByUserId: userId }));
  });

  it("mantiene la autorización de firma: otro userId no puede firmar", async () => {
    const local = createLocalDb();
    harness.getDb.mockResolvedValue(local.db);
    const owner = committeeOperatingRulesRouter.createCaller(context(7183));
    const created = await owner.create(validInput());
    await owner.requestApprovals({ operatingRuleId: created.id, approvers: [{ approverId: 7183, approverRole: "president", approvalOrder: 1 }] });
    const approval = local.tables.operating_rules_approvals[0];
    const other = committeeOperatingRulesRouter.createCaller(context(9012));
    await expect(other.signApproval({ approvalId: approval.id, signatureData: "not-signed" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(approval.status).toBe("pending");
    expect(approval.signatureData).toBeUndefined();
    expect(local.tables.committee_operating_rules[0].status).toBe("draft");
  });
});
