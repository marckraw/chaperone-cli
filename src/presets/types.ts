import type { CustomRule, ToolConfig } from "../check/types.ts";

export interface IntegrationsConfig {
  respectEslintIgnore?: boolean;
  respectPrettierIgnore?: boolean;
  useTypescriptPaths?: boolean;
}

export interface ChaperonePreset {
  name: string;
  description: string;
  version?: string;
  extends?: string[];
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
