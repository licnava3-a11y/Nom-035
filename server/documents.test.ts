import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { appRouter } from "./routers";
import { getDb } from "./db";
import {
  documents,
  documentParticipants,
  signatures,
  users,
} from "../drizzle/schema";
import type { TrpcContext } from "./_core/context";

type AuthenticatedUser = NonNullable<TrpcContext["user"]>;

const fixtureOpenId = `documents-test-admin-${process.pid}-${Date.now()}`;
let fixtureUser: AuthenticatedUser;
const createdDocumentIds: number[] = [];

function assertDisposableDatabaseBeforeWrite(): void {
  const rawUrl = process.env.DATABASE_URL;
  if (!rawUrl) {
    throw new Error(
      "documents.test.ts requiere DATABASE_URL de una DB temporal desechable"
    );
  }

  const url = new URL(rawUrl);
  const isLoopback = new Set(["localhost", "127.0.0.1", "::1"]).has(
    url.hostname
  );
  const databaseName = decodeURIComponent(url.pathname.replace(/^\//, ""));
  const isTestDatabase =
    /(?:^|[_-])(test|testing|ci|integration)(?:$|[_-])/i.test(databaseName);
  if (!isLoopback || !isTestDatabase) {
    throw new Error(
      `Refusing documents fixture write outside loopback/test DB (host=${url.hostname}, database=${databaseName})`
    );
  }
}

async function createAdminFixture(): Promise<void> {
  assertDisposableDatabaseBeforeWrite();
  const db = await getDb();
  if (!db) throw new Error("Database not available for documents fixture");

  await db.insert(users).values({
    openId: fixtureOpenId,
    name: "Documents Test Admin",
    email: `${fixtureOpenId}@example.invalid`,
    loginMethod: "test-fixture",
    role: "admin",
    departamento: "Administración",
  });
  const [created] = await db
    .select()
    .from(users)
    .where(eq(users.openId, fixtureOpenId))
    .limit(1);
  if (!created) {
    throw new Error("Could not verify persisted admin fixture user");
  }
  fixtureUser = created as AuthenticatedUser;
}

function createAdminContext(): TrpcContext {
  if (!fixtureUser) throw new Error("Admin fixture user was not initialized");
  return {
    user: fixtureUser,
    req: { protocol: "https", headers: {} } as TrpcContext["req"],
    res: { clearCookie: () => {} } as TrpcContext["res"],
  };
}

beforeAll(createAdminFixture);

afterAll(async () => {
  const db = await getDb();
  if (!db || !fixtureUser) return;

  // Only remove rows created by this file, in FK-safe child-to-parent order.
  if (createdDocumentIds.length > 0) {
    await db
      .delete(signatures)
      .where(inArray(signatures.documentId, createdDocumentIds));
    await db
      .delete(documentParticipants)
      .where(inArray(documentParticipants.documentId, createdDocumentIds));
    await db.delete(documents).where(inArray(documents.id, createdDocumentIds));
  }
  await db.delete(users).where(eq(users.id, fixtureUser.id));
});

describe("documents router - Acta de Recorrido", () => {
  it("should save acta de recorrido with signatures", async () => {
    const caller = appRouter.createCaller(createAdminContext());

    const result = await caller.documents.saveActaRecorrido({
      title: "Acta de Recorrido - Test",
      organizacion: "Empresa Test",
      fecha: "2026-02-04",
      horaInicio: "09:00",
      horaFin: "12:00",
      objetivo: "Verificar condiciones de seguridad",
      alcance: "Todas las áreas de producción",
      observaciones: [
        {
          area: "Producción",
          descripcion: "Falta de señalización",
          riesgo: "Riesgo medio",
          accionCorrectiva: "Instalar señalización",
          responsable: "Juan Pérez",
          plazo: "2026-03-01",
        },
      ],
      participantes: [
        {
          nombre: "María González",
          cargo: "Coordinadora de Seguridad",
          curp: undefined,
          ine: undefined,
        },
      ],
      firmas: [
        {
          url: "data:image/png;base64,test",
          nombre: "María González",
          cargo: "Coordinadora de Seguridad",
          userId: fixtureUser.id,
        },
      ],
      status: "final",
    });

    createdDocumentIds.push(result.documentId);
    expect(result.success).toBe(true);
    expect(result.folio).toBeDefined();
    expect(result.documentId).toBeDefined();

    const db = await getDb();
    const [persisted] = await db!
      .select()
      .from(documents)
      .where(eq(documents.id, result.documentId));
    const persistedSignatures = await db!
      .select()
      .from(signatures)
      .where(eq(signatures.documentId, result.documentId));
    expect(persisted?.createdBy).toBe(fixtureUser.id);
    expect(persisted?.type).toBe("acta_recorrido");
    expect(persistedSignatures).toHaveLength(1);
    expect(persistedSignatures[0]?.userId).toBe(fixtureUser.id);
  });

  it("should save acta final de resultados with signatures", async () => {
    const caller = appRouter.createCaller(createAdminContext());

    const result = await caller.documents.saveActaFinalResultados({
      title: "Acta Final de Resultados - Test",
      organizacion: "Empresa Test",
      rfc: "TEST123456ABC",
      domicilio: "Calle Test 123",
      telefono: "5551234567",
      actividadPrincipal: "Manufactura",
      fechaEvaluacion: "2026-02-04",
      esUnidadVerificacion: false,
      metodoUtilizado: "Cuestionario NOM-035",
      guiaReferencia: "Guía de referencia III",
      areasTrabajo: "Producción, Administración",
      numeroTrabajadores: "50",
      resultadosGenerales: "Nivel de riesgo medio",
      factoresRiesgoIdentificados: "Carga de trabajo, jornadas laborales",
      accionesControl: [
        {
          nivel: "Medio",
          descripcion: "Implementar pausas activas",
          fechaProgramada: "2026-03-01",
          responsable: "RH",
          avance: "0%",
        },
      ],
      firmas: [
        {
          url: "data:image/png;base64,test",
          nombre: "Director General",
          cargo: "Director",
          userId: fixtureUser.id,
        },
      ],
      status: "final",
    });

    createdDocumentIds.push(result.documentId);
    expect(result.success).toBe(true);
    expect(result.folio).toBeDefined();
    expect(result.documentId).toBeDefined();

    const db = await getDb();
    const [persisted] = await db!
      .select()
      .from(documents)
      .where(eq(documents.id, result.documentId));
    const persistedSignatures = await db!
      .select()
      .from(signatures)
      .where(eq(signatures.documentId, result.documentId));
    expect(persisted?.createdBy).toBe(fixtureUser.id);
    expect(persisted?.type).toBe("acta_final_resultados");
    expect(persistedSignatures).toHaveLength(1);
    expect(persistedSignatures[0]?.userId).toBe(fixtureUser.id);
  });

  it("should list all documents", async () => {
    const documentsList = await appRouter
      .createCaller(createAdminContext())
      .documents.list({});
    expect(Array.isArray(documentsList)).toBe(true);
  });

  it("should filter documents by type", async () => {
    const documentsList = await appRouter
      .createCaller(createAdminContext())
      .documents.list({ type: "acta_recorrido" });
    expect(Array.isArray(documentsList)).toBe(true);
    documentsList.forEach(doc => expect(doc.type).toBe("acta_recorrido"));
  });
});
