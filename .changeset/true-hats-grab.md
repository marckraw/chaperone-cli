---
chaperone-cli: patch
---

chaperone --version says where Chaperone runs from: npx, pnpm dlx or yarn dlx when it runs from a package-manager cache, global only for a global install, and the folder otherwise. It used to say "global" for all of them.
