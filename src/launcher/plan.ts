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
  return {
    kind: "fail",
    message: `this repository pins ${pin.version} in ${configLabel}; with chaperone-cli the version lives in package.json: ` +
      `install chaperone-cli@${pin.version} (npm i -D chaperone-cli@${pin.version}) and remove the field`,
  };
}
