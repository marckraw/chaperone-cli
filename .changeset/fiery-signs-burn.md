---
chaperone-cli: patch
---

Chaperone now stops when the process that started it exits without stopping it, such as a package manager sent SIGTERM on its own: it ends the tools it is running and exits with code 2. Windows is unchanged.
