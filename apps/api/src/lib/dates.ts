import { z } from "zod";
import { AppError } from "./errors.js";

const DAY = 86_400_000;
export const dateRangeQuery = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
});

/** Analytics require a bounded date range; default is the last 30 days (§10.7). */
export function resolveRange(q: { from?: string; to?: string }, maxDays = 366 * 25): { from: Date; to: Date } {
  const to = q.to ? endOfDayIfDateOnly(q.to) : new Date();
  const from = q.from ? new Date(q.from) : new Date(to.getTime() - 30 * DAY);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw new AppError(400, "invalid_date", "from/to must be ISO dates");
  if (from > to) throw new AppError(400, "invalid_date", "from must be before to");
  if (to.getTime() - from.getTime() > maxDays * DAY) throw new AppError(400, "range_too_large", `Date range cannot exceed ${maxDays} days`);
  return { from, to };
}

function endOfDayIfDateOnly(s: string): Date {
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T23:59:59.999Z`) : new Date(s);
}
