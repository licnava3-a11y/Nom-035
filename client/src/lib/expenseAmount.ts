/** MySQL DECIMAL(10,2), with numeric values accepted at the UI boundary. */
export type ExpenseAmount = string | number | null | undefined;
export type ExpenseCurrency = "MXN" | "USD" | "EUR";

/**
 * Keep the decimal string exact; missing/invalid amounts are not zero.
 * The schema allows eight integer digits and two decimal places. Values outside
 * that contract are not rounded or truncated into a different monetary amount.
 */
export function normalizeExpenseAmount(value: ExpenseAmount): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  if (typeof value === "number" && !Number.isFinite(value)) return null;

  const match = /^([+-]?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(value).trim());
  if (!match) return null;

  const integer = match[2].replace(/^0+(?=\d)/, "");
  if (integer.length > 8) return null;
  const fraction = (match[3] ?? "").padEnd(2, "0");
  const sign = match[1] === "-" && (integer !== "0" || fraction !== "00") ? "-" : "";
  return `${sign}${integer}.${fraction}`;
}

export function formatExpenseAmount(
  value: ExpenseAmount,
  currency: ExpenseCurrency = "MXN",
): string {
  const decimal = normalizeExpenseAmount(value);
  if (decimal === null) return "—";

  // DECIMAL(10,2) is within the range in which Number + Intl retain every cent.
  // Conversion is for display only; editing/saving uses the exact decimal string.
  return new Intl.NumberFormat("es-MX", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(decimal));
}
