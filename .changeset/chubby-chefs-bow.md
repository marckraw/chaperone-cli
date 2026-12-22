---
chaperone-cli: minor
---

Rules can have examples: code the rule must flag ("bad") and code it must let pass ("good"), each naming the file it would be in. Every check tries the rule on them, and fails when the rule is wrong, so a rule that catches nothing no longer looks like clean code. A violation shows the first of each. Every rule in the built-in presets has them; in your own rules they are optional, and the report counts the rules without.
