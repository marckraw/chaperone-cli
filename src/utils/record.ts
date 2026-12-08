/**
 * A JSON-style object: not null, not an array. Its fields are unknown until each is checked.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
