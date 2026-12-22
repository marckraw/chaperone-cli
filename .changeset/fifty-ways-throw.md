---
chaperone-cli: minor
---

A new preset, `chaperone/no-type-workarounds`, for the ways around the type checker: `x as unknown as Y`, `x as never`, and `@ts-ignore`, `@ts-nocheck` or `@ts-expect-error`. Each is a rule of its own that can be switched off, and a setting says where they are fine, such as in tests. Use it next to `chaperone/no-any`.
