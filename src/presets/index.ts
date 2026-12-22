import type { ChaperonePreset } from "./types.ts";
import { pureFunctionsPreset } from "./pure-functions.ts";
import { presentationalComponentsPreset } from "./presentational-components.ts";
import { packageEssentialsPreset } from "./package-essentials.ts";
import { cliPreset } from "./cli.ts";
import { npmPackagePreset } from "./npm-package.ts";
import { noAnyPreset } from "./no-any.ts";
import { noCommentsPreset } from "./no-comments.ts";
import { noTypeWorkaroundsPreset } from "./no-type-workarounds.ts";
import { layeredArchitecturePreset } from "./layered-architecture.ts";
import { reactLayeredPreset } from "./react-layered.ts";
import { reactNativeExpoPreset } from "./react-native-expo.ts";
import { reactServerComponentsPreset } from "./react-server-components.ts";
import { singleReactComponentPerFilePreset } from "./single-react-component-per-file.ts";

export type { ChaperonePreset } from "./types.ts";

/**
 * Registry of built-in presets.
 * Use "chaperone/<name>" in the config's `extends` array.
 */
const builtInPresets: Record<string, ChaperonePreset> = {
  // Foundation presets (composable building blocks)
  "pure-functions": pureFunctionsPreset,
  "presentational-components": presentationalComponentsPreset,
  "single-react-component-per-file": singleReactComponentPerFilePreset,
  "package-essentials": packageEssentialsPreset,
  "no-comments": noCommentsPreset,
  "no-any": noAnyPreset,
  "no-type-workarounds": noTypeWorkaroundsPreset,

  // What the project is
  cli: cliPreset,
  "npm-package": npmPackagePreset,

  // Architecture presets
  "layered-architecture": layeredArchitecturePreset,
  "react-layered": reactLayeredPreset,
  "react-native-expo": reactNativeExpoPreset,
  "react-server-components": reactServerComponentsPreset,
};

export function getBuiltInPreset(name: string): ChaperonePreset | null {
  return builtInPresets[name] ?? null;
}

export function listBuiltInPresets(): string[] {
  return Object.keys(builtInPresets);
}
