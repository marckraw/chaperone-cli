import type { CustomRule, PresetReference, ToolConfig } from "../check/types.ts";

export type SettingValue = string | number | boolean | string[];

/** Without a `default`, a project has to give the setting, and `example` is what the examples use */
export type PresetSetting = { description: string } & (
  | { default: SettingValue; example?: SettingValue }
  | { default?: undefined; example: SettingValue }
);

export interface IntegrationsConfig {
  respectEslintIgnore?: boolean;
  respectPrettierIgnore?: boolean;
  useTypescriptPaths?: boolean;
}

export interface ChaperonePreset {
  name: string;
  description: string;
  version?: string;
  /** What a project can fill in, by name. The rules say {{name}} where the value goes. */
  settings?: Record<string, PresetSetting>;
  extends?: PresetReference[];
  rules?: {
    typescript?: ToolConfig;
    eslint?: ToolConfig;
    prettier?: ToolConfig;
    custom?: CustomRule[];
  };
  include?: string[];
  exclude?: string[];
  integrations?: IntegrationsConfig;
}
