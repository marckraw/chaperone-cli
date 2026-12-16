/** The legacy pin rules and their messages. Pure. */

import type { PinState } from "./pin.ts";

/** Environment values that switch something on: anything but "", "0" and "false". */
export function isTruthyEnv(value: string | undefined): boolean {
  return value !== undefined && value !== "" && value !== "0" && value.toLowerCase() !== "false";
}

type PinDecision =
  | { kind: "continue" }
  | { kind: "match" | "ignore" | "fail"; message: string };

export function decidePin(pin: PinState, configLabel: string, version: string, ignorePin: boolean): PinDecision {
  if (pin.kind !== "pinned") return { kind: "continue" };
  if (pin.version === version) {
    return { kind: "match", message: `remove "chaperoneVersion" from ${configLabel}: the version now lives in package.json.` };
  }
  if (ignorePin) {
    return {
      kind: "ignore",
      message: `CHAPERONE_IGNORE_PIN is set: running ${version}, ignoring ${pin.version} (pinned in ${configLabel}).`,
    };
  }
  if (isBeforeNpm(pin.version)) {
    // A binary-era version: npm will never have it, so installing it is not the way out.
    return {
      kind: "fail",
      message: `this repository pins ${pin.version} in ${configLabel}, a version from before Chaperone was on npm: ` +
        `remove the field to run the chaperone-cli in package.json (${version}), or keep using the ${pin.version} binary. ` +
        `See MIGRATION.md, "Moving to the npm package".`,
    };
  }
  return {
    kind: "fail",
    message: `this repository pins ${pin.version} in ${configLabel}; with chaperone-cli the version lives in package.json: ` +
      `install chaperone-cli@${pin.version} (npm i -D chaperone-cli@${pin.version}) and remove the field`,
  };
}

/** The first version on npm. Versions before it were GitHub-release binaries only. */
export const FIRST_NPM_VERSION = "0.13.0";

/** Whether a version (MAJOR.MINOR.PATCH, a pre-release suffix ignored) predates {@link FIRST_NPM_VERSION}. */
export function isBeforeNpm(version: string): boolean {
  const parse = (value: string) => value.split("-", 1)[0]!.split(".").map(Number);
  const [a, b] = [parse(version), parse(FIRST_NPM_VERSION)];
  for (let index = 0; index < 3; index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference < 0;
  }
  return false;
}
