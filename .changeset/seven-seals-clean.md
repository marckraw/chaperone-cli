---
chaperone-cli: minor
---

Remove `chaperone analyze` and the AI SDK. Chaperone no longer calls AI APIs: ask your coding agent to write rules from CLAUDE.md or AGENTS.md instead. `chaperone analyze` now exits with code 2 and says so; the `analyze`, `runAnalyze` and `formatAnalyzeResult` exports are gone. The package no longer depends on `ai` and `@ai-sdk/anthropic`, so installing it no longer brings in `@opentelemetry/api`, `swr` or a `react` peer. Configs with `aiInstructions`, `source` or `originalText` still load; those fields are not read.
