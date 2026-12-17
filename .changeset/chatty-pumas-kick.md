---
chaperone-cli: minor
---

TypeScript is now an optional peer dependency (`^5.0.0 || ^6.0.0`) instead of a dependency, so Chaperone uses the project's own TypeScript and installs no second copy. Only the `reserved-names` and `registered-in-map` rules need it (and `init`, for a `tsconfig.json` with comments). In a project without TypeScript, or with TypeScript 7 or older than 5, those two rules report a rule error that names what they found. npm refuses to install alongside a TypeScript outside the range (`ERESOLVE`), and pnpm and yarn warn.
