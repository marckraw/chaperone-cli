## Project Overview

Chaperone is a code enforcer CLI tool that ensures codebase conventions are followed. It detects existing tools (TypeScript, ESLint, Prettier) and enforces custom rules.

## Technology Stack

- **Runtime**: Node 24 or later
- **Language**: TypeScript, run by Node directly (type stripping): relative imports end in `.ts`, and only erasable syntax is allowed (no enums, namespaces or constructor parameter properties). tsconfig enforces both.
- **Package manager**: npm
- **Tests**: `node:test` with `node:assert/strict` (`assertMatchObject` from `src/testing/assert.ts` for partial matches)
- **Release binaries**: still compiled with `bun build --compile` (build.ts) until MAR-6005 moves Chaperone to npm. That is the only use of Bun left: nothing else needs it.

## Commands

```bash
# Development
npm install              # Install dependencies
npm run dev              # Run the CLI from source (node src/cli.ts)

# Testing and checks
npm test                 # Run the tests (node --test)
npm run check            # Chaperone checks itself: tsc, oxlint and the rules in .chaperone.json
npm run lint             # oxlint alone (.oxlintrc.json)
npm run typecheck        # tsc --noEmit

# Building the release binaries (needs bun on the PATH)
npm run build            # Build for current platform
npm run build:all        # Build for all platforms
```

Use npm, not Bun, yarn or pnpm: `npm install`, `npm run`, `npx`.

## Linting

oxlint runs a short list of mostly type-aware rules (`.oxlintrc.json`), inside `npm run check` and in CI.

- Fix findings; don't silence them. Where a rule is wrong for one line, use `// oxlint-disable-next-line <rule>` with a comment saying why.
- Every type assertion in source (`as X`, not `as const`) needs a `// SAFETY:` comment just before it, saying what makes it true. One comment covers every assertion in its statement, so it must speak for each. Where nothing is guaranteed, say so: "compatibility: kept as in 1.x; the input is not validated here". In new code, prefer a type guard or a narrowing check, which needs no comment.
- In existing code, a lint fix must not change behaviour, error text or exported types: annotate it (a SAFETY comment, or a narrow disable with its reason) rather than rewriting it.

## Changesets

Always use the CLI command to create changesets — never create `.changeset/*.md` files manually:

```bash
npx changeset               # Interactive prompt for package, bump type, summary
npx changeset --empty       # A change that releases nothing (tests, tooling, docs)
```

## File Conventions

- Use `.ts` extension for all TypeScript files (no `.tsx` needed - this is a CLI tool)
- Keep modules focused and single-purpose
- Prefer pure (side-effect-free) functions whenever possible—they're easier to test and reason about. Isolate side effects (I/O, network, DB, filesystem, time, randomness) at the edges.
- Export types from their respective modules
