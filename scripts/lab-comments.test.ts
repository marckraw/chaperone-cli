import assert from "node:assert/strict";
import { test } from "node:test";
import { commentStarts } from "./lab-comments.ts";

test("commentStarts finds comments, and not text that looks like one", () => {
  const code = [
    "#!/usr/bin/env node", "/** one */", 'const a = "// no"; // two', "const b = <p {/* three */ ...a}>// no {/* four */} /* no */</p>;",
    "const c = <a.b /* five */ x={1 /* six */}>{a} // no</a.b>;", "const d = /[/*]/; // seven", "// eight", "/** nine */",
  ].join("\n");
  const found = [...commentStarts("a.tsx", code)].sort((x, y) => x - y).map((start) => /one|two|three|four|five|six|seven|eight|nine|no/.exec(code.slice(start))?.[0]);
  assert.deepEqual(found, ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine"]);
});
