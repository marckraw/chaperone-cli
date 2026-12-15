import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { formatMarker, isOwnMarker, parseMarker, type LaunchMarker } from "./marker.ts";
import {
  compareVersionsDescending,
  defaultInUse,
  formatIgnoreNote,
  formatVersionLine,
  isTruthyEnv,
  planLaunch,
} from "./plan.ts";
import { NO_DEFAULT, type MachineDefault, type PinState } from "./pin.ts";

describe("the launch marker", () => {
  test("round-trips", () => {
    const marker: LaunchMarker = { version: "0.9.0", mode: "exec", pid: 4242 };
    assert.strictEqual(formatMarker(marker), "0.9.0 exec 4242");
    assert.deepStrictEqual(parseMarker(formatMarker(marker)), marker);
    assert.deepStrictEqual(parseMarker("1.2.3-rc.1 spawn 7"), { version: "1.2.3-rc.1", mode: "spawn", pid: 7 });
  });

  test("ignores anything else", () => {
    for (const value of [undefined, "", "1", "0.9.0 fork 1", "0.9.0 exec", "0.9.0 exec abc"]) {
      assert.strictEqual(parseMarker(value), null);
    }
  });

  test("counts only in the process it was made for", () => {
    const exec: LaunchMarker = { version: "0.9.0", mode: "exec", pid: 100 };
    const spawn: LaunchMarker = { version: "0.9.0", mode: "spawn", pid: 100 };
    // exec: the pinned binary took over the launcher's pid
    assert.strictEqual(isOwnMarker(exec, { pid: 100, ppid: 1 }), true);
    // a child of the pinned binary (a command rule running chaperone) inherited it
    assert.strictEqual(isOwnMarker(exec, { pid: 101, ppid: 100 }), false);
    // spawn: the pinned binary is the launcher's child
    assert.strictEqual(isOwnMarker(spawn, { pid: 101, ppid: 100 }), true);
    assert.strictEqual(isOwnMarker(spawn, { pid: 102, ppid: 101 }), false);
  });
});

describe("planLaunch (the recursion guard)", () => {
  const pinned = (version: string): PinState => ({ kind: "pinned", version });
  const base = { selfVersion: "0.10.0", ownMarker: null, ignorePin: false, machineDefault: NO_DEFAULT };

  test("launches a pinned version that differs from this binary's", () => {
    assert.deepStrictEqual(planLaunch({ ...base, pin: pinned("0.9.0") }), { action: "launch", version: "0.9.0", source: "pin" });
  });

  test("never launches when the versions already match", () => {
    assert.deepStrictEqual(planLaunch({ ...base, pin: pinned("0.10.0") }), { action: "run-self", reason: "same-version" });
  });

  test("never launches from a process the launcher started", () => {
    const ownMarker: LaunchMarker = { version: "0.10.0", mode: "exec", pid: 1 };
    // Even if the config changed in between and now pins something else
    assert.deepStrictEqual(planLaunch({ ...base, ownMarker, pin: pinned("0.11.0") }), { action: "run-self", reason: "launched" });
  });

  test("fails when the launched binary is not the version it was launched as", () => {
    const ownMarker: LaunchMarker = { version: "0.9.0", mode: "exec", pid: 1 };
    const plan = planLaunch({ ...base, ownMarker, pin: pinned("0.9.0") });
    assert.strictEqual(plan.action, "fail");
    assert.ok(String((plan.action === "fail" && plan.message)).includes('launched as Chaperone 0.9.0, but it is 0.10.0'));
    assert.ok(String((plan.action === "fail" && plan.message)).includes('"chaperone cache clear 0.9.0"'));
  });

  test("runs this binary without a usable pin", () => {
    assert.deepStrictEqual(planLaunch({ ...base, pin: { kind: "none" } }), { action: "run-self", reason: "no-pin" });
    assert.deepStrictEqual(planLaunch({ ...base, pin: { kind: "invalid", message: "x" } }), { action: "run-self", reason: "invalid-pin" });
  });

  test("CHAPERONE_IGNORE_PIN runs this binary", () => {
    assert.deepStrictEqual(planLaunch({ ...base, ignorePin: true, pin: pinned("0.9.0") }), { action: "run-self", reason: "ignored" });
  });
});

describe("formatVersionLine", () => {
  const base = { selfVersion: "0.10.0", configLabel: ".chaperone.json", cached: true, ignorePin: false, machineDefault: NO_DEFAULT };

  test("without a config: the version alone, as before", () => {
    assert.strictEqual(formatVersionLine({ ...base, configLabel: null, pin: { kind: "none" } }), "chaperone v0.10.0");
  });

  test("with a config that pins nothing: says how to pin", () => {
    assert.strictEqual(formatVersionLine({ ...base, pin: { kind: "none" } }), 'chaperone v0.10.0 (not pinned: "chaperone pin" pins it in .chaperone.json)');
  });

  test("pinned to this version", () => {
    assert.strictEqual(formatVersionLine({ ...base, pin: { kind: "pinned", version: "0.10.0" } }), "chaperone v0.10.0 (pinned in .chaperone.json)");
  });

  test("pinned to another version: that version first, then the launcher's", () => {
    assert.strictEqual(formatVersionLine({ ...base, pin: { kind: "pinned", version: "0.9.0" } }), "chaperone v0.9.0 (pinned in .chaperone.json, launched by v0.10.0)");
    assert.strictEqual(formatVersionLine({ ...base, cached: false, pin: { kind: "pinned", version: "0.9.0" } }), "chaperone v0.9.0 (pinned in .chaperone.json, launched by v0.10.0; downloaded on first use)");
  });

  test("an invalid pin and an ignored pin say so", () => {
    assert.strictEqual(formatVersionLine({ ...base, pin: { kind: "invalid", message: "bad" } }), "chaperone v0.10.0 (.chaperone.json: bad)");
    assert.strictEqual(formatVersionLine({ ...base, ignorePin: true, pin: { kind: "pinned", version: "0.9.0" } }), "chaperone v0.10.0 (CHAPERONE_IGNORE_PIN is set: ignoring v0.9.0, pinned in .chaperone.json)");
  });
});

const FILE = { kind: "file", label: "~/.config/chaperone/config.json" } as const;
const ENV = { kind: "env" } as const;
const fileDefault = (version: string): MachineDefault => ({ kind: "set", version, origin: FILE });
const envDefault = (version: string): MachineDefault => ({ kind: "set", version, origin: ENV });

describe("planLaunch with a machine default", () => {
  const base = { selfVersion: "0.10.1", ownMarker: null, ignorePin: false, pin: { kind: "none" } as PinState };

  test("where nothing is pinned, launches the machine default", () => {
    assert.deepStrictEqual(planLaunch({ ...base, machineDefault: fileDefault("0.7.1") }), {
      action: "launch",
      version: "0.7.1",
      source: "default",
    });
    assert.deepStrictEqual(planLaunch({ ...base, machineDefault: envDefault("0.8.0") }), {
      action: "launch",
      version: "0.8.0",
      source: "default",
    });
  });

  test("a repository's own pin always wins", () => {
    const machineDefault = fileDefault("0.7.1");
    assert.deepStrictEqual(planLaunch({ ...base, machineDefault, pin: { kind: "pinned", version: "0.9.0" } }), {
      action: "launch",
      version: "0.9.0",
      source: "pin",
    });
    assert.deepStrictEqual(planLaunch({ ...base, machineDefault, pin: { kind: "pinned", version: "0.10.1" } }), {
      action: "run-self",
      reason: "same-version",
    });
    // An invalid pin is reported by loading the config (exit 2): the default never stands in for it
    assert.deepStrictEqual(planLaunch({ ...base, machineDefault, pin: { kind: "invalid", message: "x" } }), {
      action: "run-self",
      reason: "invalid-pin",
    });
  });

  test("a default that names this binary's version runs it", () => {
    assert.deepStrictEqual(planLaunch({ ...base, machineDefault: fileDefault("0.10.1") }), { action: "run-self", reason: "same-version" });
  });

  test("an invalid default fails (exit code 2), saying where it came from", () => {
    const fromFile = planLaunch({ ...base, machineDefault: { kind: "invalid", message: "bad value", origin: FILE } });
    assert.strictEqual(fromFile.action === "fail" && fromFile.error, "invalid-machine-default");
    assert.ok(String((fromFile.action === "fail" && fromFile.message)).startsWith("the machine default in ~/.config/chaperone/config.json is invalid: bad value\n"));
    assert.ok(String((fromFile.action === "fail" && fromFile.message)).includes('"chaperone default --clear"'));
    assert.ok(String((fromFile.action === "fail" && fromFile.message)).endsWith("Nothing ran."));

    const fromEnv = planLaunch({ ...base, machineDefault: { kind: "invalid", message: "bad value", origin: ENV } });
    assert.ok(String((fromEnv.action === "fail" && fromEnv.message)).startsWith("the machine default from CHAPERONE_DEFAULT_VERSION is invalid: bad value\n"));
    assert.ok(String((fromEnv.action === "fail" && fromEnv.message)).includes("set CHAPERONE_DEFAULT_VERSION to an exact version, or unset it"));
  });

  test("CHAPERONE_IGNORE_PIN ignores the machine default, valid or not", () => {
    assert.deepStrictEqual(planLaunch({ ...base, ignorePin: true, machineDefault: fileDefault("0.7.1") }), {
      action: "run-self",
      reason: "ignored",
    });
    assert.deepStrictEqual(planLaunch({ ...base, ignorePin: true, machineDefault: { kind: "invalid", message: "x", origin: ENV } }), {
      action: "run-self",
      reason: "ignored",
    });
  });

  test("a process the launcher started never launches again, whatever the default says", () => {
    const ownMarker: LaunchMarker = { version: "0.10.1", mode: "exec", pid: 1 };
    assert.deepStrictEqual(planLaunch({ ...base, ownMarker, machineDefault: fileDefault("0.7.1") }), { action: "run-self", reason: "launched" });
    const wrong: LaunchMarker = { version: "0.7.1", mode: "exec", pid: 1 };
    const plan = planLaunch({ ...base, ownMarker: wrong, machineDefault: fileDefault("0.7.1") });
    assert.ok(String((plan.action === "fail" && plan.message)).includes("launched as Chaperone 0.7.1, but it is 0.10.1"));
  });
});

describe("defaultInUse (for the hint and the update notice)", () => {
  const base = { selfVersion: "0.10.1", ignorePin: false, pin: { kind: "none" } as PinState };

  test("is the default when it chose this binary's version", () => {
    assert.deepStrictEqual(defaultInUse({ ...base, machineDefault: envDefault("0.10.1") }), { version: "0.10.1", origin: ENV });
  });

  test("is null when a pin decides, the default names another version, it is ignored, or there is none", () => {
    assert.strictEqual(defaultInUse({ ...base, pin: { kind: "pinned", version: "0.10.1" }, machineDefault: fileDefault("0.10.1") }), null);
    assert.strictEqual(defaultInUse({ ...base, machineDefault: fileDefault("0.7.1") }), null);
    assert.strictEqual(defaultInUse({ ...base, ignorePin: true, machineDefault: fileDefault("0.10.1") }), null);
    assert.strictEqual(defaultInUse({ ...base, machineDefault: NO_DEFAULT }), null);
  });
});

describe("formatVersionLine with a machine default", () => {
  const base = { selfVersion: "0.10.1", configLabel: ".chaperone.json", cached: true, ignorePin: false, pin: { kind: "none" } as PinState };

  test("names the default first, where it comes from, and the launcher", () => {
    assert.strictEqual(formatVersionLine({ ...base, machineDefault: fileDefault("0.7.1") }), "chaperone v0.7.1 (machine default in ~/.config/chaperone/config.json, launched by v0.10.1)");
    assert.strictEqual(formatVersionLine({ ...base, machineDefault: envDefault("0.7.1") }), "chaperone v0.7.1 (machine default from CHAPERONE_DEFAULT_VERSION, launched by v0.10.1)");
    assert.strictEqual(formatVersionLine({ ...base, cached: false, machineDefault: fileDefault("0.7.1") }), "chaperone v0.7.1 (machine default in ~/.config/chaperone/config.json, launched by v0.10.1; downloaded on first use)");
  });

  test("also where there is no config at all", () => {
    assert.strictEqual(formatVersionLine({ ...base, configLabel: null, machineDefault: envDefault("0.7.1") }), "chaperone v0.7.1 (machine default from CHAPERONE_DEFAULT_VERSION, launched by v0.10.1)");
  });

  test("a default of this binary's version, an ignored default and an invalid one", () => {
    assert.strictEqual(formatVersionLine({ ...base, machineDefault: fileDefault("0.10.1") }), "chaperone v0.10.1 (machine default in ~/.config/chaperone/config.json)");
    assert.strictEqual(formatVersionLine({ ...base, ignorePin: true, machineDefault: fileDefault("0.7.1") }), "chaperone v0.10.1 (CHAPERONE_IGNORE_PIN is set: ignoring v0.7.1, the machine default in ~/.config/chaperone/config.json)");
    assert.strictEqual(formatVersionLine({ ...base, machineDefault: { kind: "invalid", message: "bad value", origin: ENV } }), "chaperone v0.10.1 (machine default from CHAPERONE_DEFAULT_VERSION: bad value)");
  });

  test("a pinned repository names its pin, never the default", () => {
    assert.strictEqual(formatVersionLine({ ...base, pin: { kind: "pinned", version: "0.9.0" }, machineDefault: fileDefault("0.7.1") }), "chaperone v0.9.0 (pinned in .chaperone.json, launched by v0.10.1)");
  });
});

describe("formatIgnoreNote", () => {
  const base = { selfVersion: "0.10.1", configLabel: ".chaperone.json" };
  const none: PinState = { kind: "none" };

  test("names what CHAPERONE_IGNORE_PIN set aside: the pin, or the machine default", () => {
    assert.strictEqual(formatIgnoreNote({ ...base, pin: { kind: "pinned", version: "0.9.0" }, machineDefault: NO_DEFAULT }), "CHAPERONE_IGNORE_PIN is set: running 0.10.1, not 0.9.0 (pinned in .chaperone.json).");
    assert.strictEqual(formatIgnoreNote({ ...base, pin: none, machineDefault: fileDefault("0.7.1") }), "CHAPERONE_IGNORE_PIN is set: running 0.10.1, not 0.7.1 (the machine default in ~/.config/chaperone/config.json).");
    assert.strictEqual(formatIgnoreNote({ ...base, pin: none, machineDefault: { kind: "invalid", message: "bad value", origin: ENV } }), "CHAPERONE_IGNORE_PIN is set: running 0.10.1, ignoring the machine default from CHAPERONE_DEFAULT_VERSION, which is invalid: bad value");
  });

  test("says nothing when nothing was set aside", () => {
    assert.strictEqual(formatIgnoreNote({ ...base, pin: none, machineDefault: NO_DEFAULT }), null);
    assert.strictEqual(formatIgnoreNote({ ...base, pin: none, machineDefault: fileDefault("0.10.1") }), null);
  });
});

describe("helpers", () => {
  test("isTruthyEnv", () => {
    assert.deepStrictEqual(["1", "true", "yes"].map(isTruthyEnv), [true, true, true]);
    assert.deepStrictEqual([undefined, "", "0", "false", "FALSE"].map(isTruthyEnv), [false, false, false, false, false]);
  });

  test("compareVersionsDescending sorts newest first", () => {
    assert.deepStrictEqual(["0.9.0", "0.10.0", "0.10.0-rc.1", "0.8.12", "1.0.0"].sort(compareVersionsDescending), [
      "1.0.0",
      "0.10.0",
      "0.10.0-rc.1",
      "0.9.0",
      "0.8.12",
    ]);
  });
});
