// @vitest-environment happy-dom
import * as React from "react";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { drizzle } from "drizzle-orm/mysql2";
import type { SQL } from "drizzle-orm";
import { getCaseMetrics } from "./caseMetrics";
import CasesMetrics from "../client/src/pages/CasesMetrics";

type Metrics = Awaited<ReturnType<typeof getCaseMetrics>>;
type Range = { startDate?: string; endDate?: string };
type ChartData = { labels: string[]; datasets: Array<{ label: string; data: number[] }> };
const harness = vi.hoisted(() => ({
  request: undefined as ((input: Range) => Promise<Metrics>) | undefined,
  queries: vi.fn(),
  charts: new Map<string, ChartData>(),
  pdf: vi.fn(),
}));

// Local UI boundaries only. Real React, CasesMetrics, DateRangeFilter and Radix
// remain mounted. Canvas rendering and tRPC transport are not E2E evidence.
vi.mock("@/lib/trpc", async () => {
  const { useState, useEffect } = await import("react");
  return { trpc: {
    cases: { getMetrics: { useQuery: (input: Range) => {
      const [result, setResult] = useState<{ data?: Metrics; isLoading: boolean }>({ isLoading: true });
      const key = JSON.stringify(input);
      useEffect(() => {
        let current = true;
        harness.queries(input);
        harness.request!(input).then(data => {
          if (current) setResult({ data, isLoading: false });
        });
        return () => { current = false; };
      }, [key]);
      return result;
    } } },
    reports: { generateCasesPDF: { useMutation: () => ({ mutateAsync: harness.pdf }) } },
  } };
});
vi.mock("react-chartjs-2", async () => {
  const { createElement } = await import("react");
  const chart = ({ data }: { data: ChartData }) => {
    harness.charts.set(data.datasets[0].label, data);
    return createElement("canvas", { "data-testid": data.datasets[0].label });
  };
  return { Line: chart, Pie: chart, Bar: chart };
});

const dialect = new MySqlDialect();
const fields = [{ name: "count", columnType: 8 }];
const tuple = (rows: unknown[]) => [rows, fields];
const compile = (query: SQL) => dialect.sqlToQuery(query);

function queuedDatabase(results: unknown[]) {
  return { execute: vi.fn(async (_query: SQL) => results.shift()) };
}

// Synthetic, finite local runtime records only; no database URL or connection.
// The adapter exercises query parameters and MySQL2 aggregate result shapes.
function localDatabase() {
  const records = [
    { createdAt: new Date("2026-12-05T12:00:00Z"), type: "mobbing", priority: "high", status: "open", days: null },
    { createdAt: new Date("2026-10-27T12:00:00Z"), type: "stress", priority: "medium", status: "closed", days: 5 },
  ];
  return { execute: vi.fn(async (query: SQL) => {
    const { sql, params } = compile(query);
    let index = 0;
    const start = sql.includes("`createdAt` >= ?") ? params[index++] as Date : undefined;
    const end = sql.includes("`createdAt` <= ?") ? params[index++] as Date : undefined;
    const selected = records.filter(row => (!start || row.createdAt >= start) && (!end || row.createdAt <= end));
    if (sql.includes("AVG(DATEDIFF")) {
      const closed = selected.filter(row => row.days !== null);
      return tuple([{ avgDays: closed.length ? (closed.reduce((sum, row) => sum + row.days!, 0) / closed.length).toFixed(4) : null }]);
    }
    const key = sql.includes(" as month") ? "month" : sql.includes(" as type") ? "type" : sql.includes(" as priority") ? "priority" : "status";
    const counts = new Map<string, number>();
    for (const row of selected) {
      const value = key === "month" ? row.createdAt.toISOString().slice(0, 7) : row[key];
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    const rows = [...counts].map(([value, count]) => ({ [key]: value, count: String(count) }));
    if (key === "month") rows.sort((a, b) => String(b.month).localeCompare(String(a.month)));
    return tuple(rows);
  }) };
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  harness.charts.clear();
  harness.queries.mockClear();
  harness.pdf.mockClear();
  harness.request = input => getCaseMetrics(localDatabase(), input);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.setPointerCapture = () => {};
  HTMLElement.prototype.releasePointerCapture = () => {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("cases.getMetrics: MySQL2 results and bound date ranges", () => {
  it("uses the local corrected helper in the existing endpoint", () => {
    const router = readFileSync("server/routers.ts", "utf8");
    const endpoint = router.slice(router.indexOf("    getMetrics: committeeProcedure"), router.indexOf("    getByEmployeeId:", router.indexOf("    getMetrics: committeeProcedure")));
    expect(endpoint).toContain("return getCaseMetrics(dbInstance, input)");
    expect(endpoint).not.toContain(".rows");
  });

  it("extracts [rows, fields] and normalizes COUNT/BIGINT/DECIMAL without returning metadata", async () => {
    const database = queuedDatabase([
      tuple([{ month: "2026-12", count: "3" }, { month: "2026-11", count: 2 }]),
      tuple([{ type: "mobbing", count: BigInt(3) }, { type: "stress", count: "2" }]),
      tuple([{ avgDays: "4.5000" }]),
      tuple([{ priority: "high", count: "5" }]),
      tuple([{ status: "open", count: "3" }, { status: "closed", count: 2 }]),
    ]);
    expect(await getCaseMetrics(database)).toEqual({
      casesByMonth: [{ month: "2026-12", count: 3 }, { month: "2026-11", count: 2 }],
      casesByType: [{ type: "mobbing", count: 3 }, { type: "stress", count: 2 }],
      avgResolutionTime: 4.5,
      casesByPriority: [{ priority: "high", count: 5 }],
      casesByStatus: [{ status: "open", count: 3 }, { status: "closed", count: 2 }],
    });
    expect(database.execute).toHaveBeenCalledTimes(5);
  });

  it("works through the real Drizzle mysql2 adapter with an in-memory client boundary", async () => {
    const database = drizzle.mock();
    const responses = [
      tuple([{ month: "2026-12", count: "2" }]),
      tuple([{ type: "stress", count: "2" }]),
      tuple([{ avgDays: "1.5000" }]),
      tuple([{ priority: "medium", count: "2" }]),
      tuple([{ status: "closed", count: "2" }]),
    ];
    const query = vi.fn(async () => responses.shift());
    // drizzle.mock creates an inert client object; attaching only query cannot
    // open a connection, and still exercises MySql2Session/PreparedQuery.
    Object.assign(database.$client, { query });
    const metrics = await getCaseMetrics(database, { startDate: "2026-12-05", endDate: "2026-12-05" });
    expect(metrics.casesByMonth).toEqual([{ month: "2026-12", count: 2 }]);
    expect(metrics.avgResolutionTime).toBe(1.5);
    expect(query).toHaveBeenCalledTimes(5);
    expect(query.mock.calls[0]).toEqual([
      expect.objectContaining({ sql: expect.stringContaining("`createdAt` >= ?") }),
      [new Date("2026-12-05T00:00:00.000Z"), new Date("2026-12-05T23:59:59.999Z")],
    ]);
  });

  it("represents a genuinely empty database with empty series and a zero null average", async () => {
    const database = queuedDatabase([tuple([]), tuple([]), tuple([{ avgDays: null }]), tuple([]), tuple([])]);
    expect(await getCaseMetrics(database, {})).toEqual({ casesByMonth: [], casesByType: [], avgResolutionTime: 0, casesByPriority: [], casesByStatus: [] });
  });

  it("does not silently turn an unsupported driver shape into empty charts", async () => {
    await expect(getCaseMetrics({ execute: async () => ({ rows: [{ month: "2026-12", count: 1 }] }) })).rejects.toThrow("Unexpected MySQL2 result");
  });

  it("keeps offset ISO instants intact and binds the same bounds in every aggregate", async () => {
    const database = localDatabase();
    const input = { startDate: "2026-12-05T00:00:00-06:00", endDate: "2026-12-05T23:59:59.999-06:00" };
    const result = await getCaseMetrics(database, input);
    expect(result.casesByMonth).toEqual([{ month: "2026-12", count: 1 }]);
    for (const [query] of database.execute.mock.calls) {
      const compiled = compile(query);
      expect(compiled.params).toEqual([new Date(input.startDate), new Date(input.endDate)]);
      expect(compiled.sql).not.toContain(input.startDate);
      expect(compiled.sql).not.toContain(input.endDate);
      expect(compiled.sql).toContain("`createdAt` >= ?");
      expect(compiled.sql).toContain("`createdAt` <= ?");
      expect(compiled.sql).not.toContain("DATE(`cases`.`createdAt`)");
    }
    const resolution = compile(database.execute.mock.calls[2][0]);
    expect(resolution.sql).toMatch(/WHERE .*closedAt.* IS NOT NULL\s+AND/s);
  });

  it.each(["startDate", "endDate"] as const)("supports a single %s boundary", async key => {
    const database = localDatabase();
    await getCaseMetrics(database, { [key]: "2026-12-05" });
    for (const [query] of database.execute.mock.calls) {
      const compiled = compile(query);
      expect(compiled.params).toEqual([new Date(key === "startDate" ? "2026-12-05T00:00:00.000Z" : "2026-12-05T23:59:59.999Z")]);
      expect(compiled.sql).toContain(key === "startDate" ? "`createdAt` >= ?" : "`createdAt` <= ?");
    }
  });

  it("applies an inclusive date-only day, retains trend ordering/limit, and has no filter when cleared", async () => {
    const database = localDatabase();
    const all = await getCaseMetrics(database, {});
    const yesterday = await getCaseMetrics(database, { startDate: "2026-12-05", endDate: "2026-12-05" });
    expect(all.casesByMonth).toEqual([{ month: "2026-12", count: 1 }, { month: "2026-10", count: 1 }]);
    expect(yesterday.casesByMonth).toEqual([{ month: "2026-12", count: 1 }]);
    expect(yesterday.casesByType).toEqual([{ type: "mobbing", count: 1 }]);
    expect(yesterday.casesByPriority).toEqual([{ priority: "high", count: 1 }]);
    expect(yesterday.casesByStatus).toEqual([{ status: "open", count: 1 }]);
    expect(all.avgResolutionTime).toBe(5);
    expect(yesterday.avgResolutionTime).toBe(0);
    const unfiltered = compile(database.execute.mock.calls[0][0]);
    expect(unfiltered.params).toEqual([]);
    expect(unfiltered.sql).toMatch(/GROUP BY DATE_FORMAT.*ORDER BY month DESC\s+LIMIT 12/s);
    expect(unfiltered.sql).not.toContain("WHERE");
    expect(await getCaseMetrics(database, {})).toEqual(all);
  });

  it.each(["not-a-date", "2026-02-30", "2026-13-01", "2026-12-05' OR 1=1 --"])("rejects malformed date %s before querying", async startDate => {
    const database = localDatabase();
    await expect(getCaseMetrics(database, { startDate })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(database.execute).not.toHaveBeenCalled();
  });

  it("rejects reversed ranges before querying", async () => {
    const database = localDatabase();
    await expect(getCaseMetrics(database, { startDate: "2026-12-06", endDate: "2026-12-05" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(database.execute).not.toHaveBeenCalled();
  });
});

describe("CasesMetrics runtime: actual API series passed to Chart.js boundary", () => {
  it("passes all nonempty numeric aggregates to the existing line, pie and bar charts", async () => {
    const metrics = await harness.request!({});
    render(React.createElement(CasesMetrics));
    await screen.findByTestId("Casos Registrados");
    const trend = harness.charts.get("Casos Registrados")!;
    expect(trend.labels).toEqual(metrics.casesByMonth.map(row => row.month).reverse());
    expect(trend.datasets[0].data).toEqual(metrics.casesByMonth.map(row => row.count).reverse());
    expect(harness.charts.get("Casos por Tipo")!.labels).toEqual(["Mobbing", "Estrés"]);
    expect(harness.charts.get("Casos por Tipo")!.datasets[0].data).toEqual(metrics.casesByType.map(row => row.count));
    expect(harness.charts.get("Casos por Prioridad")!.labels).toEqual(["Alta", "Media"]);
    expect(harness.charts.get("Casos por Estado")!.labels).toEqual(["Abierto", "Cerrado"]);
    for (const data of harness.charts.values()) {
      expect(data.labels.length).toBeGreaterThan(0);
      expect(data.datasets[0].data.reduce((sum, count) => sum + count, 0)).toBe(2);
      expect(data.datasets[0].data.every(count => typeof count === "number")).toBe(true);
    }
    expect(screen.getByText("5 días")).toBeTruthy();
    expect(harness.pdf).not.toHaveBeenCalled();
  });

  it("the real Ayer preset narrows the query and chart data, and Limpiar restores them", async () => {
    // Keep real timers for Radix; freeze only the wall-clock Date used by presets.
    const NativeDate = Date;
    vi.stubGlobal("Date", class extends NativeDate {
      constructor(...args: [] | [string | number | Date]) {
        super(args.length ? args[0] as string : "2026-12-06T12:00:00Z");
      }
      static now() { return new NativeDate("2026-12-06T12:00:00Z").getTime(); }
    });
    render(React.createElement(CasesMetrics));
    await screen.findByTestId("Casos Registrados");
    const before = harness.charts.get("Casos Registrados")!;
    fireEvent.keyDown(screen.getAllByRole("combobox")[1], { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "Ayer", exact: true }));
    await waitFor(() => expect(harness.charts.get("Casos Registrados")!.datasets[0].data).toEqual([1]));
    expect(harness.charts.get("Casos Registrados")!.labels).toEqual(["2026-12"]);
    const lastInput = harness.queries.mock.calls.at(-1)![0] as Range;
    const from = new Date(); from.setDate(from.getDate() - 1); from.setHours(0, 0, 0, 0);
    const to = new Date(from); to.setHours(23, 59, 59, 999);
    expect(lastInput).toEqual({ startDate: from.toISOString(), endDate: to.toISOString() });
    expect(harness.charts.get("Casos por Tipo")!.labels).toEqual(["Mobbing"]);
    fireEvent.click(screen.getByRole("button", { name: "Limpiar", exact: true }));
    await waitFor(() => expect(harness.charts.get("Casos Registrados")!.datasets[0].data).toEqual(before.datasets[0].data));
    expect(harness.charts.get("Casos Registrados")!.labels).toEqual(before.labels);
    expect(harness.queries.mock.calls.at(-1)![0]).toEqual({});
    expect(harness.pdf).not.toHaveBeenCalled();
  });
});
