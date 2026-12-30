/** Whether a variable says yes: it is set, and not to "", "0" or "false". */
export const truthy = (value: string | undefined): boolean =>
  value !== undefined && value !== "" && value !== "0" && value.toLowerCase() !== "false";

/** Every CI service sets it. */
export function isCI(env: Record<string, string | undefined>): boolean {
  return truthy(env["CI"]);
}
