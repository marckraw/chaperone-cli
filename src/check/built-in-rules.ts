import { getBuiltInPreset } from "../presets/index.ts";
import { validateRule } from "./config-schema.ts";
import { fillPreset } from "./preset-settings.ts";
import type { CustomRule } from "./types.ts";

/**
 * The rules of a built-in preset ("chaperone/cli") with these settings.
 *
 * @throws {Error} when there is no such preset, or a setting is wrong
 */
export function builtInRules(name: string, settings: Record<string, unknown> = {}): CustomRule[] {
  const preset = getBuiltInPreset(name.replace(/^chaperone\//, ""));
  if (!preset) throw new Error(`there is no preset ${name}`);
  const { errors, presetErrors, preset: filled } = fillPreset({ ...preset }, settings, name);
  const rules = filled?.["rules"];
  if (typeof rules !== "object" || rules === null || !("custom" in rules) || !Array.isArray(rules.custom)) {
    throw new Error([...errors, ...presetErrors].join("; ") || `${name} has no rules`);
  }
  const entries: unknown[] = rules.custom;
  return entries.flatMap((entry, index) => validateRule(entry, name, ["rules", "custom", index]).rule ?? []);
}
