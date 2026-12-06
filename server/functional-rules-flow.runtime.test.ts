// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTRPCClient, httpBatchLink } from "@trpc/client";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { getTableName } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import superjson from "superjson";
import { router } from "./_core/trpc";
import type { TrpcContext } from "./_core/context";
import { committeeOperatingRulesRouter } from "./routers/committeeOperatingRules";
import { emptyOperatingRulesForm, operatingRulesPayload } from "../client/src/lib/operatingRulesForm";

// Sólo driver/efectos externos unitarios. El enlace batch, serialización, adaptador
// HTTP y procedimientos son reales, sin servidor, credenciales ni conexión DB.
const boundary = vi.hoisted(() => ({ getDb: vi.fn(), notify: vi.fn(), pdf: vi.fn() }));
vi.mock("./db", () => ({ getDb: boundary.getDb }));
vi.mock("./utils/notifyOperatingRulesChanges", () => ({ notifyOperatingRulesChanges: boundary.notify }));
vi.mock("./utils/generateOperatingRulesPDF", () => ({ generateOperatingRulesPDF: boundary.pdf }));

const api = router({ committeeOperatingRules: committeeOperatingRulesRouter });
const userId = 7193;
const context = {
  user: { id: userId, name: "Persona del contrato unitario", role: "admin", openId: "unit-only" },
  req: {}, res: {},
} as TrpcContext;

function driver() {
  const tables = new Map<string, Record<string, any>[]>();
  const rows = (table: any) => {
    const name = getTableName(table);
    if (!tables.has(name)) tables.set(name, []);
    return tables.get(name)!;
  };
  const dialect = new MySqlDialect();
  let sequence = 927;
  const matches = (row: Record<string, any>, condition: any) => {
    const { sql, params } = dialect.sqlToQuery(condition);
    const column = /`[^`]+`\.`([^`]+)`\s*=\s*\?/.exec(sql)?.[1];
    const property = column === "operating_rule_id" ? "operatingRuleId" : column;
    if (!property) throw new Error(`WHERE no soportado por el driver unitario: ${sql}`);
    return row[property] === params[0] && (!sql.includes("'pending'") || row.status === "pending");
  };
  const db = {
    insert: vi.fn((table: any) => ({ values: async (value: Record<string, any>) => {
      const stored = { ...value, id: ++sequence };
      rows(table).push(stored);
      return [{ insertId: stored.id }];
    } })),
    select: () => ({ from: (table: any) => {
      let predicate = (_row: Record<string, any>) => true;
      const result = () => rows(table).filter(predicate).map(row => ({ ...row }));
      const chain = {
        leftJoin: () => chain,
        where: (condition: any) => { predicate = row => matches(row, condition); return chain; },
        orderBy: () => chain,
        limit: async (count: number) => result().slice(0, count),
        then: (resolve: any, reject: any) => Promise.resolve(result()).then(resolve, reject),
      };
      return chain;
    } }),
    delete: (table: any) => ({ where: async (condition: any) => {
      tables.set(getTableName(table), rows(table).filter(row => !matches(row, condition)));
      return [{ affectedRows: 1 }];
    } }),
    update: (table: any) => ({ set: (patch: Record<string, any>) => ({ where: async (condition: any) => {
      let affectedRows = 0;
      for (const row of rows(table)) if (matches(row, condition)) { Object.assign(row, patch); affectedRows++; }
      return [{ affectedRows }];
    } }) }),
  };
  return { db, tables };
}

function payload(version = "FLOW927") {
  const { changeDescription: _editOnly, ...input } = operatingRulesPayload({
    ...emptyOperatingRulesForm(), version, effectiveDate: "2026-12-06",
    objectives: "Definir las responsabilidades y procedimientos del comité para prevenir riesgos psicosociales.",
    structure: "Representantes de empresa y trabajadores", roles: "Presidencia y secretaría",
    meetingFrequency: "Mensual", quorum: "Mayoría de miembros", decisionMaking: "Mayoría simple",
    communication: "Comunicados internos", caseHandling: "Recepción confidencial y seguimiento",
    confidentiality: "Resguardo de datos", amendments: "Por acuerdo del comité", signatures: "[]",
  });
  return input;
}

function transport() {
  const captured: Array<{ url: string; method: string; body: any }> = [];
  const client = createTRPCClient<typeof api>({ links: [httpBatchLink({
    url: "http://unit.invalid/api/trpc",
    transformer: superjson,
    fetch: async (url, init) => {
      const req = new Request(url, init as RequestInit);
      const response = await fetchRequestHandler({
        endpoint: "/api/trpc", req, router: api, createContext: () => context,
      });
      captured.push({ url: req.url, method: req.method, body: await response.clone().json() });
      return response;
    },
  })] });
  return { client, captured };
}

beforeEach(() => {
  vi.clearAllMocks();
  boundary.notify.mockResolvedValue(undefined);
});

describe("rules-flow: contrato HTTP batch real con driver unitario", () => {
  it("reproduce success undefined del parser antiguo y comprueba ID/contenido por lecturas independientes", async () => {
    const local = driver();
    boundary.getDb.mockResolvedValue(local.db);
    const { client, captured } = transport();
    const input = payload();
    const created = await client.committeeOperatingRules.create.mutate(input);
    const response = captured[0];
    expect(response.method).toBe("POST");
    expect(new URL(response.url).pathname).toBe("/api/trpc/committeeOperatingRules.create");
    expect(new URL(response.url).searchParams.get("batch")).toBe("1");
    expect(Array.isArray(response.body)).toBe(true);
    expect(response.body).toHaveLength(1);
    const obsolete = response.body.result?.data?.json ?? response.body.result?.data;
    expect(obsolete?.success).toBeUndefined(); // Causa exacta del fallo E2E archivado.
    expect(superjson.deserialize(response.body[0].result.data)).toEqual({ success: true, id: 928 });
    expect(created).toEqual({ success: true, id: 928 });

    const listed = await client.committeeOperatingRules.list.query();
    const unique = listed.filter(rule => rule.version === input.version);
    expect(unique).toHaveLength(1);
    expect(unique[0].id).toBe(created.id);
    const saved = await client.committeeOperatingRules.getById.query({ id: unique[0].id });
    expect(saved).toMatchObject({ ...input, id: created.id, status: "draft", createdBy: userId });
    expect(local.tables.get("committee_operating_rules_versions")?.[0]).toMatchObject({
      operatingRuleId: created.id, versionNumber: 1, version: input.version, objectives: input.objectives,
    });
  });

  it("GET independiente sin batch devuelve el contrato que consume query del spec E2E", async () => {
    const local = driver();
    boundary.getDb.mockResolvedValue(local.db);
    const { client } = transport();
    const created = await client.committeeOperatingRules.create.mutate(payload());
    const input = encodeURIComponent(JSON.stringify({ json: { id: created.id } }));
    const response = await fetchRequestHandler({
      endpoint: "/api/trpc", router: api, createContext: () => context,
      req: new Request(`http://unit.invalid/api/trpc/committeeOperatingRules.getById?input=${input}`),
    });
    expect(response.ok).toBe(true);
    const envelope = await response.json();
    expect(Array.isArray(envelope)).toBe(false);
    expect(envelope.error).toBeUndefined();
    const saved = envelope.result.data?.json ?? envelope.result.data;
    expect(saved).toMatchObject({
      id: created.id, version: "FLOW927", objectives: payload().objectives, status: "draft", createdBy: userId,
    });
  });

  it("mantiene solicitud, firma, activación y lectura de aprobación persistida después de crear", async () => {
    const local = driver();
    boundary.getDb.mockResolvedValue(local.db);
    const { client } = transport();
    const created = await client.committeeOperatingRules.create.mutate(payload());
    await client.committeeOperatingRules.requestApprovals.mutate({
      operatingRuleId: created.id,
      approvers: [{ approverId: userId, approverRole: "president", approvalOrder: 1 }],
    });
    const pending = await client.committeeOperatingRules.getApprovalStatus.query({ operatingRuleId: created.id });
    expect(pending.summary).toMatchObject({ total: 1, signed: 0, pending: 1, allApproved: false });
    expect(pending.approvals[0]).toMatchObject({ approverId: userId, status: "pending" });
    expect(pending.approvals[0].id).not.toBe(userId);
    const signatureData = "data:image/png;base64,unit-driver-only";
    expect(await client.committeeOperatingRules.signApproval.mutate({
      approvalId: pending.approvals[0].id, signatureData, signatureMethod: "digital_pad",
    })).toEqual({ success: true, allApproved: true });
    const approved = await client.committeeOperatingRules.getById.query({ id: created.id });
    expect(approved).toMatchObject({ id: created.id, status: "active", approvedBy: userId });
    expect(approved.approvedAt).toBeInstanceOf(Date);
    const persisted = await client.committeeOperatingRules.getApprovalStatus.query({ operatingRuleId: created.id });
    expect(persisted.summary).toMatchObject({ total: 1, signed: 1, allApproved: true });
    expect(persisted.approvals[0]).toMatchObject({ signatureData, status: "signed" });
    expect(persisted.approvals[0].signedAt).toBeInstanceOf(Date);
  });

  it("no acepta HTTP/contrato de éxito cuando el driver falla y la lista sigue sin el registro", async () => {
    const local = driver();
    local.db.insert.mockImplementationOnce(() => ({ values: async () => { throw new Error("Driver unitario falla"); } }));
    boundary.getDb.mockResolvedValue(local.db);
    const { client, captured } = transport();
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(client.committeeOperatingRules.create.mutate(payload("FAIL927"))).rejects.toMatchObject({
        message: "Error al crear las bases de funcionamiento",
        data: { code: "INTERNAL_SERVER_ERROR" },
      });
      expect(captured[0].body[0].error).toBeDefined();
      const listed = await client.committeeOperatingRules.list.query();
      expect(listed.filter(rule => rule.version === "FAIL927")).toHaveLength(0);
      expect(boundary.notify).not.toHaveBeenCalled();
    } finally {
      errorLog.mockRestore();
    }
  });
});
