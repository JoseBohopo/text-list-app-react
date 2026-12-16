import type { Category, Priority } from "./types/useListStore.types";

const PRIORITIES = new Set<string>([
  "low",
  "medium",
  "high",
] satisfies Priority[]);

const CATEGORIES = new Set<string>([
  "work",
  "personal",
  "shopping",
  "health",
  "other",
] satisfies Category[]);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function isDateString(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

export function isPriority(value: unknown): value is Priority {
  return typeof value === "string" && PRIORITIES.has(value);
}

export function isCategory(value: unknown): value is Category {
  return typeof value === "string" && CATEGORIES.has(value);
}
