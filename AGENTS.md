## Project Overview

Chaperone is a code enforcer CLI tool that ensures codebase conventions are followed. It detects existing tools (TypeScript, ESLint, Prettier) and enforces custom rules.

## Technology Stack

- **Runtime**: Bun (NOT Node.js/npm)
- **Language**: TypeScript
- **Build System**: Bun

## Commands - ALWAYS use Bun

```bash
# Development
bun run dev              # Run CLI in development mode
bun run src/cli.ts       # Run CLI directly

# Building
bun run build            # Build for current platform
bun run build:all        # Build for all platforms

# Testing and checks
bun test                 # Run tests
bun run check            # Chaperone checks itself: tsc, oxlint and the rules in .chaperone.json
bun run lint             # oxlint alone (.oxlintrc.json)

# Linking globally
bun link                 # Link package globally for development
```

## IMPORTANT: Do NOT use npm, yarn, or pnpm

This project is built with Bun. Always use `bun` commands:

- ❌ `npm install` → ✅ `bun install`
- ❌ `npm run` → ✅ `bun run`
- ❌ `npx` → ✅ `bunx`

## Linting

oxlint runs a short list of mostly type-aware rules (`.oxlintrc.json`), inside `bun run check` and in CI. It needs Node 22.18 or later on the PATH (CI sets up Node 24).

- Fix findings; don't silence them. Where a rule is wrong for one line, use `// oxlint-disable-next-line <rule>` with a comment saying why.
- Every type assertion in source (`as X`, not `as const`) needs a `// SAFETY:` comment just before it, saying what makes it true. One comment covers every assertion in its statement, so it must speak for each. Where nothing is guaranteed, say so: "compatibility: kept as in 1.x; the input is not validated here". In new code, prefer a type guard or a narrowing check, which needs no comment.
- In existing code, a lint fix must not change behaviour, error text or exported types: annotate it (a SAFETY comment, or a narrow disable with its reason) rather than rewriting it.

## Changesets

Always use the CLI command to create changesets — never create `.changeset/*.md` files manually:

```bash
bunx changeset              # Interactive prompt for package, bump type, summary
```

## File Conventions

- Use `.ts` extension for all TypeScript files (no `.tsx` needed - this is a CLI tool)
- Keep modules focused and single-purpose
- Prefer pure (side-effect-free) functions whenever possible—they're easier to test and reason about. Isolate side effects (I/O, network, DB, filesystem, time, randomness) at the edges.
- Export types from their respective modules
