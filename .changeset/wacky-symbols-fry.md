---
chaperone-cli: patch
---

Prettier's results are read the same in CI as locally. With `CI=true` Prettier colours its output, which Chaperone couldn't read, so a repository with unformatted files failed with "Prettier exited with code 1 without reporting any file" instead of getting its warnings.
