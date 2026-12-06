// @vitest-environment happy-dom
import * as React from "react";
import { createElement } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql2";
import type { Pool } from "mysql2/promise";
import type { inferRouterOutputs } from "@trpc/server";
import type { TrpcContext } from "./_core/context";
import { committeeOperatingRulesRouter } from "./routers/committeeOperatingRules";
import { GlobalSearch } from "../client/src/components/GlobalSearch";

// Local runtime boundaries only. Real tRPC middleware, schema, Drizzle SQL
// generation/row mapping, React, Radix and DOM; no HTTP or real DB connection.
const harness = vi.hoisted(() => ({
  getDb: vi.fn(),
  query: vi.fn(),
  useQuery: vi.fn(),
  setLocation: vi.fn(),
  onOpenChange: vi.fn(),
  notify: vi.fn(),
  generatePDF: vi.fn(),
  ui: { data: undefined as unknown, isLoading: false, isError: false },
}));

vi.mock("./db", () => ({ getDb: harness.getDb }));
vi.mock("./utils/notifyOperatingRulesChanges", () => ({
  notifyOperatingRulesChanges: harness.notify,
}));
vi.mock("./utils/generateOperatingRulesPDF", () => ({
  generateOperatingRulesPDF: harness.generatePDF,
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    committeeOperatingRules: {
      searchOperatingRules: {
        useQuery: (...args: unknown[]) => {
          harness.useQuery(...args);
          return harness.ui;
        },
      },
    },
  },
}));
vi.mock("wouter", () => ({ useLocation: () => ["/dashboard", harness.setLocation] }));

type SearchData = inferRouterOutputs<typeof committeeOperatingRulesRouter>["searchOperatingRules"];
type SearchRow = Pick<SearchData["results"][number],
  "id" | "version" | "status" | "objectives" | "structure" | "roles"
>;

function row(overrides: Partial<SearchRow> = {}): SearchRow {
  return {
    id: 23,
    version: "E2E-BUSQ",
    status: "draft",
    objectives: "E2E búsqueda base sintética para un comité seguro",
    structure: "Presidencia, secretaría y vocalías",
    roles: "Funciones y responsabilidades",
    ...overrides,
  };
}

function returnRows(rows: SearchRow[]) {
  // mysql2 rowsAsArray order comes from the actual select projection.
  harness.query.mockResolvedValue([rows.map(item => [
    item.id, item.version, item.status, item.objectives, item.structure, item.roles,
    "2026-12-01 12:00:00", "2026-12-05 12:00:00",
  ]), []]);
}

function caller(authenticated = true) {
  return committeeOperatingRulesRouter.createCaller({
    user: authenticated ? { id: 7, name: "Runtime search user", role: "user" } : null,
    req: {}, res: {},
  } as TrpcContext);
}

function sqlCall() {
  const [options, params] = harness.query.mock.calls.at(-1)!;
  return { sql: options.sql as string, params: params as unknown[] };
}

function renderSearch(open = true) {
  return render(createElement(GlobalSearch, { open, onOpenChange: harness.onOpenChange }));
}

function typeQuery(query: string) {
  fireEvent.change(screen.getByPlaceholderText("Buscar bases de funcionamiento..."), {
    target: { value: query },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React); // Existing Vitest TSX transform uses classic JSX.
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // A driver-shaped local object, never a URL, pool, socket or real database.
  harness.getDb.mockResolvedValue(drizzle({ client: { query: harness.query } as unknown as Pool }));
  returnRows([]);
  harness.ui.data = undefined;
  harness.ui.isLoading = false;
  harness.ui.isError = false;
});

afterEach(() => {
  cleanup();
  expect(harness.notify).not.toHaveBeenCalled();
  expect(harness.generatePDF).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("searchOperatingRules runtime contract", () => {
  it("uses only real schema columns and binds query/status/date parameters", async () => {
    const term = "x' OR 1=1 --";
    await caller().searchOperatingRules({
      query: term, status: "active", dateFrom: "2026-12-01", dateTo: "2026-12-31",
    });
    const { sql, params } = sqlCall();
    expect(sql).toContain("from `committee_operating_rules`");
    for (const column of ["version", "objectives", "structure", "roles"]) {
      expect(sql).toContain(`\`${column}\` like ?`);
    }
    expect(sql).not.toMatch(/`title`|`members`|undefined/);
    expect(sql).toContain("`committee_operating_rules`.`status` = ?");
    expect(sql).toContain("`committee_operating_rules`.`updated_at` >= ?");
    expect(sql).toContain("`committee_operating_rules`.`updated_at` <= ?");
    expect(sql).toContain("order by `committee_operating_rules`.`updated_at` desc");
    expect(sql).not.toContain(term);
    expect(params).toEqual([
      `%${term}%`, `%${term}%`, `%${term}%`, `%${term}%`,
      "active", "2026-12-01", "2026-12-31",
    ]);
  });

  it("returns stable title/description plus existing fields from legitimate rows", async () => {
    returnRows([row()]);
    const data = await caller().searchOperatingRules({ query: "E2E búsqueda base sintética" });
    expect(data).toMatchObject({ total: 1, hasMore: false, results: [{
      ...row(),
      title: "Bases de Funcionamiento - E2E-BUSQ",
      description: row().objectives,
      snippet: row().objectives,
      relevance: 5,
    }] });
    expect(data.results[0].createdAt).toBeInstanceOf(Date);
    expect(data.results[0].updatedAt).toBeInstanceOf(Date);
  });

  it("searches/ranks version and uses objectives as the description when only version matches", async () => {
    returnRows([row()]);
    const data = await caller().searchOperatingRules({ query: "e2e-busq" });
    expect(data.results[0]).toMatchObject({
      title: "Bases de Funcionamiento - E2E-BUSQ",
      description: row().objectives,
      snippet: row().objectives,
      relevance: 10,
    });
  });

  it.each(["structure", "roles"] as const)("builds a contextual description for a %s match", async field => {
    const content = `${"A".repeat(70)} contenido coincidente ${"Z".repeat(70)}`;
    returnRows([row({ [field]: content })]);
    const data = await caller().searchOperatingRules({ query: "CONTENIDO COINCIDENTE" });
    expect(data.results[0].relevance).toBe(3);
    expect(data.results[0].description).toContain("contenido coincidente");
    expect(data.results[0].description).toMatch(/^\.\.\..*\.\.\.$/);
    expect(data.results[0].description).toBe(data.results[0].snippet);
  });

  it("sorts relevance before pagination and preserves total/hasMore", async () => {
    returnRows([
      row({ id: 1, version: "V1", structure: "coincidencia" }),
      row({ id: 2, version: "V2", objectives: "coincidencia" }),
      row({ id: 3, version: "COINC", objectives: "coincidencia", roles: "coincidencia" }),
    ]);
    const data = await caller().searchOperatingRules({ query: "coinc", limit: 1, offset: 1 });
    expect(data.total).toBe(3);
    expect(data.hasMore).toBe(true);
    expect(data.results.map(item => item.id)).toEqual([2]);
    const lastPage = await caller().searchOperatingRules({ query: "coinc", limit: 1, offset: 2 });
    expect(lastPage.results.map(item => item.id)).toEqual([1]);
    expect(lastPage.hasMore).toBe(false);
  });

  it("returns the explicit empty-results contract", async () => {
    await expect(caller().searchOperatingRules({ query: "xyzabc123notfound" })).resolves.toEqual({
      results: [], total: 0, hasMore: false,
    });
  });

  it("retains protected access and rejects an unauthenticated call before DB access", async () => {
    await expect(caller(false).searchOperatingRules({ query: "test" })).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(harness.getDb).not.toHaveBeenCalled();
    expect(harness.query).not.toHaveBeenCalled();
  });

  it("retains input validation before DB access", async () => {
    await expect(caller().searchOperatingRules({ query: "" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(harness.getDb).not.toHaveBeenCalled();
    expect(harness.query).not.toHaveBeenCalled();
  });

  it("does not convert a DB failure into an empty success", async () => {
    harness.query.mockRejectedValueOnce(new Error("Local driver failure"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(caller().searchOperatingRules({ query: "test" })).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR", message: "Error al buscar bases de funcionamiento",
    });
  });
});

describe("GlobalSearch runtime UI", () => {
  it("shows guidance and disables queries below the two-character threshold", () => {
    renderSearch();
    expect(screen.getByText("Escribe al menos 2 caracteres para buscar")).toBeVisible();
    expect(harness.useQuery).toHaveBeenLastCalledWith({ query: "" }, { enabled: false });
    typeQuery("x");
    expect(harness.useQuery).toHaveBeenLastCalledWith({ query: "x" }, { enabled: false });
    expect(screen.queryByRole("status")).toBeNull();
    expect(document.querySelectorAll('[data-slot="card"]')).toHaveLength(0);
  });

  it("shows a visible empty state for a successful unmatched query", async () => {
    const term = "xyzabc123notfound";
    harness.ui.data = await caller().searchOperatingRules({ query: term });
    renderSearch();
    typeQuery(term);
    expect(harness.useQuery).toHaveBeenLastCalledWith({ query: term }, { enabled: true });
    expect(screen.getByRole("status")).toHaveTextContent(`No se encontraron resultados para "${term}"`);
    expect(screen.getByRole("status")).toBeVisible();
    expect(document.querySelectorAll('[data-slot="card"]')).toHaveLength(0);
  });

  it("shows loading without falsely declaring no results", () => {
    harness.ui.data = { results: [], total: 0, hasMore: false };
    harness.ui.isLoading = true;
    renderSearch();
    typeQuery("buscando");
    expect(screen.getByText("Buscando...")).toBeVisible();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows query errors distinctly, even when empty data is cached", () => {
    harness.ui.data = { results: [], total: 0, hasMore: false };
    harness.ui.isError = true;
    renderSearch();
    typeQuery("consulta");
    expect(screen.getByRole("alert")).toHaveTextContent("No se pudo realizar la búsqueda. Intenta nuevamente.");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("renders the router title/description and preserves the selected id navigation", async () => {
    returnRows([row()]);
    harness.ui.data = await caller().searchOperatingRules({ query: "E2E búsqueda" });
    renderSearch();
    typeQuery("E2E búsqueda");
    expect(screen.getByRole("heading", { name: "Bases de Funcionamiento - E2E-BUSQ" })).toBeVisible();
    expect(screen.getByText(row().objectives)).toBeVisible();
    expect(screen.getByText("vE2E-BUSQ")).toBeVisible();
    expect(screen.queryByText("Sin descripción")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(document.querySelector('[data-slot="card"]')!);
    expect(harness.setLocation).toHaveBeenCalledWith("/committee-operating-rules?edit=23");
    expect(harness.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("hides stale results once the query falls below the minimum length", async () => {
    returnRows([row()]);
    harness.ui.data = await caller().searchOperatingRules({ query: "E2E" });
    renderSearch();
    typeQuery("E2E");
    expect(document.querySelectorAll('[data-slot="card"]')).toHaveLength(1);
    typeQuery("");
    expect(document.querySelectorAll('[data-slot="card"]')).toHaveLength(0);
    expect(screen.getByText("Escribe al menos 2 caracteres para buscar")).toBeVisible();
  });

  it("clears the search on close and does not query a closed dialog", () => {
    const view = renderSearch();
    typeQuery("consulta");
    view.rerender(createElement(GlobalSearch, { open: false, onOpenChange: harness.onOpenChange }));
    expect(harness.useQuery).toHaveBeenLastCalledWith({ query: "" }, { enabled: false });
    expect(screen.queryByRole("dialog")).toBeNull();
    view.rerender(createElement(GlobalSearch, { open: true, onOpenChange: harness.onOpenChange }));
    expect(screen.getByPlaceholderText("Buscar bases de funcionamiento...")).toHaveValue("");
  });
});
