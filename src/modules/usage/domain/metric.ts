import type { UsageMetric } from "./usage.js";

/**
 * Aggregate an optional numeric value per entry: any unknown entry makes the
 * whole total unknown, while known entries add up.
 */
export function aggregateMetric(values: Array<number | null>): UsageMetric {
  let value: number | null = values.length === 0 ? null : 0;
  let missingMessages = 0;
  for (const item of values) {
    if (item === null) {
      missingMessages += 1;
      value = null;
    } else if (value !== null) {
      value += item;
    }
  }
  return {
    value,
    complete: missingMessages === 0 && values.length > 0,
    missing_messages: missingMessages,
  };
}
