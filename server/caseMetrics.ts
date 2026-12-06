import { TRPCError } from "@trpc/server";
import { sql, type SQL } from "drizzle-orm";
import { cases } from "../drizzle/schema";

interface MetricsDateRange {
  startDate?: string;
  endDate?: string;
}

interface MetricsDatabase {
  execute(query: SQL): Promise<unknown>;
}

type MysqlNumber = number | string | bigint | null;
type CountRow<Key extends string> = Record<Key, string> & { count: MysqlNumber };

// mysql2.execute returns [RowDataPacket[], FieldPacket[]], not { rows }.
function metricRows<Row>(result: unknown): Row[] {
  if (!Array.isArray(result) || !Array.isArray(result[0])) {
    throw new TypeError("Unexpected MySQL2 result for case metrics");
  }
  return result[0] as Row[];
}

function metricNumber(value: MysqlNumber | undefined): number {
  return Number(value ?? 0);
}

function dateBoundary(value: string, endOfDay: boolean): Date {
  const day = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(value);
  const date = new Date(value);
  // Check the calendar date as well: Date silently accepts e.g. February 30.
  const calendarDate = day && new Date(`${day[0].slice(0, 10)}T00:00:00.000Z`);
  if (!day || !Number.isFinite(date.getTime()) ||
      !calendarDate || !Number.isFinite(calendarDate.getTime()) ||
      calendarDate?.toISOString().slice(0, 10) !== value.slice(0, 10)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Fecha de métricas inválida" });
  }

  if (value.length === 10) {
    // A date without a time means the entire calendar day. ISO timestamps,
    // in contrast, retain their exact instants (including the browser offset).
    date.setUTCHours(endOfDay ? 23 : 0, endOfDay ? 59 : 0, endOfDay ? 59 : 0, endOfDay ? 999 : 0);
  }
  return date;
}

/** Read-only queries scoped to cases.getMetrics; no global DB adapter changes. */
export async function getCaseMetrics(database: MetricsDatabase, input?: MetricsDateRange) {
  const start = input?.startDate ? dateBoundary(input.startDate, false) : undefined;
  const end = input?.endDate ? dateBoundary(input.endDate, true) : undefined;
  if (start && end && start > end) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Rango de métricas inválido" });
  }

  const conditions: SQL[] = [];
  if (start) conditions.push(sql`${cases.createdAt} >= ${start}`);
  if (end) conditions.push(sql`${cases.createdAt} <= ${end}`);
  const filters = sql.join(conditions, sql` AND `);
  const where = conditions.length ? sql`WHERE ${filters}` : sql``;

  const byMonth = await database.execute(sql`
    SELECT DATE_FORMAT(${cases.createdAt}, '%Y-%m') as month, COUNT(*) as count
    FROM ${cases}
    ${where}
    GROUP BY DATE_FORMAT(${cases.createdAt}, '%Y-%m')
    ORDER BY month DESC
    LIMIT 12
  `);
  const byType = await database.execute(sql`
    SELECT ${cases.caseType} as type, COUNT(*) as count
    FROM ${cases}
    ${where}
    GROUP BY ${cases.caseType}
  `);
  const resolution = await database.execute(sql`
    SELECT AVG(DATEDIFF(${cases.closedAt}, ${cases.createdAt})) as avgDays
    FROM ${cases}
    WHERE ${cases.closedAt} IS NOT NULL
    ${conditions.length ? sql`AND ${filters}` : sql``}
  `);
  const byPriority = await database.execute(sql`
    SELECT ${cases.priority} as priority, COUNT(*) as count
    FROM ${cases}
    ${where}
    GROUP BY ${cases.priority}
  `);
  const byStatus = await database.execute(sql`
    SELECT ${cases.status} as status, COUNT(*) as count
    FROM ${cases}
    ${where}
    GROUP BY ${cases.status}
  `);

  return {
    casesByMonth: metricRows<CountRow<"month">>(byMonth).map(row => ({ ...row, count: metricNumber(row.count) })),
    casesByType: metricRows<CountRow<"type">>(byType).map(row => ({ ...row, count: metricNumber(row.count) })),
    avgResolutionTime: metricNumber(metricRows<{ avgDays: MysqlNumber }>(resolution)[0]?.avgDays),
    casesByPriority: metricRows<CountRow<"priority">>(byPriority).map(row => ({ ...row, count: metricNumber(row.count) })),
    casesByStatus: metricRows<CountRow<"status">>(byStatus).map(row => ({ ...row, count: metricNumber(row.count) })),
  };
}
