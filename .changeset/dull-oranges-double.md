---
chaperone-cli: minor
---

A new preset, `chaperone/no-any`: no `any` in TypeScript, because a type says what a value is and `any` says nothing. Its settings say which files it looks in and where `any` is fine. It uses a new option of `only-in`, `types`: the names of types that belong in some files and nowhere else, such as `"any"`, `"Function"` or `"React.FC"`. It finds them where a type is written, not where the word is.
