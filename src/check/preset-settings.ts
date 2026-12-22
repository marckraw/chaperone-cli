/**
 * Presets that take settings: a preset holds the lesson, and each project fills in its own names.
 *
 * The preset declares its settings and writes `{{name}}` where a value goes. The project gives the
 * values in `extends`: `{ "preset": "chaperone/cli", "settings": { "name": ["src/cli.ts"] } }`.
 */

import { z } from "zod";
import { didYouMean } from "../utils/suggest.ts";

const valueSchema = z.union([z.string().min(1), z.number(), z.boolean(), z.array(z.string().min(1))]);
export type SettingValue = z.infer<typeof valueSchema>;

/** One setting, as the preset declares it. Without a `default`, a project has to give it. */
export const settingSchema = z
  .strictObject({
    description: z.string().min(1),
    default: valueSchema.optional(),
    /** A value the preset's own examples work with, also shown in errors (default: `default`) */
    example: valueSchema.optional(),
  })
  .refine((setting) => setting.default !== undefined || setting.example !== undefined, {
    error: 'needs a "default", or an "example" when a project has to give it',
  });
export type PresetSetting = z.infer<typeof settingSchema>;

const declaredSchema = z.record(z.string().regex(/^[A-Za-z][\w-]*$/, "is not a name"), settingSchema);

const PLACEHOLDER = /\{\{\s*([A-Za-z][\w-]*)\s*\}\}/g;

export interface FilledPreset {
  /** The preset with the project's values in place; undefined when there are errors */
  preset?: Record<string, unknown>;
  /** The preset as its own examples need it, when the project's values are other ones */
  forExamples?: Record<string, unknown>;
  /** The values in use, defaults included: two uses of one preset can be compared */
  values: Record<string, SettingValue>;
  /** What is wrong in the settings a project gave */
  errors: string[];
  /** What is wrong in the preset itself */
  presetErrors: string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function kindOf(value: SettingValue): string {
  if (Array.isArray(value)) return "a list of texts";
  return typeof value === "string" ? "a text" : `a ${typeof value}`;
}

/** Whether a value can stand where the preset's own one does. One text is a list of one. */
function fits(value: SettingValue, sample: SettingValue): boolean {
  if (Array.isArray(sample)) return Array.isArray(value) || typeof value === "string";
  return typeof value === typeof sample && !Array.isArray(value);
}

/** Puts the values in place of `{{name}}`, in texts, lists and keys. */
function fill(raw: Record<string, unknown>, values: Record<string, SettingValue>, problems: Set<string>): Record<string, unknown> {
  const inText = (text: string, where: string, inExamples: boolean): string =>
    text.replace(PLACEHOLDER, (placeholder: string, name: string) => {
      const value = Object.hasOwn(values, name) ? values[name] : undefined;
      if (value === undefined) {
        // Example code may well say style={{ color }}
        if (!inExamples) problems.add(`uses {{${name}}}, which is not in its "settings"${didYouMean(name, Object.keys(values))}`);
        return placeholder;
      }
      if (!Array.isArray(value)) return String(value);
      if (where === "message") return value.join(", ");
      problems.add(`{{${name}}} is a list, so it can't be part of a longer text ("${text}"): use it alone, or in a "message"`);
      return placeholder;
    });

  const alone = (value: unknown): SettingValue | undefined => {
    if (typeof value !== "string") return undefined;
    const name = /^\{\{\s*([A-Za-z][\w-]*)\s*\}\}$/.exec(value)?.[1];
    return name !== undefined && Object.hasOwn(values, name) ? values[name] : undefined;
  };

  // oxlint-disable-next-line quality/no-unknown-returns -- a preset may hold any JSON; the loader validates the result
  const walk = (value: unknown, where: string, inExamples: boolean): unknown => {
    if (typeof value === "string") {
      const whole = where === "message" ? undefined : alone(value);
      return whole ?? inText(value, where, inExamples);
    }
    if (Array.isArray(value)) {
      return value.flatMap((item: unknown) => {
        const whole = alone(item);
        return Array.isArray(whole) ? whole : [walk(item, where, inExamples)];
      });
    }
    if (!isPlainObject(value)) return value;
    return walkObject(value, inExamples);
  };
  const walkObject = (value: Record<string, unknown>, inExamples: boolean): Record<string, unknown> =>
    Object.fromEntries(
      Object.entries(value).map(([key, child]) => [
        inText(key, "key", inExamples),
        walk(child, key, inExamples || key === "examples"),
      ])
    );

  const { settings: _declared, ...rest } = raw;
  return walkObject(rest, false);
}

/** Fill a preset with the settings a project gave it. `name` is how errors call the preset. */
export function fillPreset(raw: Record<string, unknown>, given: Record<string, unknown>, name: string): FilledPreset {
  const filled: FilledPreset = { values: {}, errors: [], presetErrors: [] };
  const declared = declaredSchema.safeParse(raw["settings"] ?? {});
  if (!declared.success) {
    filled.presetErrors = declared.error.issues.map((issue) => `"${["settings", ...issue.path].join(".")}": ${issue.message}`);
    return filled;
  }
  const settings = declared.data;
  const names = Object.keys(settings);

  for (const key of Object.keys(given)) {
    if (names.includes(key)) continue;
    const known = names.length === 0 ? "it takes no settings" : `it takes: ${names.join(", ")}`;
    filled.errors.push(`${name} has no setting "${key}"${didYouMean(key, names) || ` (${known})`}`);
  }

  const samples: Record<string, SettingValue> = {};
  for (const [key, setting] of Object.entries(settings)) {
    const sample = setting.example ?? setting.default;
    if (sample === undefined) continue; // The schema asks for one of the two
    samples[key] = sample;

    const own = Object.hasOwn(given, key) ? given[key] : setting.default;
    if (own === undefined) {
      filled.errors.push(`${name} needs the setting "${key}": ${setting.description} (for example ${JSON.stringify(sample)})`);
      continue;
    }
    const value = valueSchema.safeParse(own);
    if (!value.success || !fits(value.data, sample)) {
      filled.errors.push(`setting "${key}" of ${name} must be ${kindOf(sample)} (for example ${JSON.stringify(sample)})`);
      continue;
    }
    filled.values[key] = Array.isArray(sample) && typeof value.data === "string" ? [value.data] : value.data;
  }
  if (filled.errors.length > 0) return filled;

  const problems = new Set<string>();
  // Without settings there is nothing to fill in, and {{ }} is only text
  const preset = names.length === 0 ? raw : fill(raw, filled.values, problems);
  filled.presetErrors = [...problems];
  if (problems.size > 0) return filled;
  filled.preset = preset;
  if (JSON.stringify(samples) !== JSON.stringify(filled.values)) filled.forExamples = fill(raw, samples, problems);
  return filled;
}

/** The values a preset's own examples are written for: enough to try it without a project. */
export function sampleSettings(settings: Readonly<Record<string, PresetSetting>> = {}): Record<string, SettingValue | undefined> {
  return Object.fromEntries(Object.entries(settings).map(([name, setting]) => [name, setting.example ?? setting.default]));
}
