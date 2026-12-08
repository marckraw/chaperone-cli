import { eslintCompatPlugin } from "@oxlint/plugins";

import { requireSafetyCommentForTypeAssertionRule } from "./rules/require-safety-comment-for-type-assertion.ts";

/**
 * The one anti-slop rule we take: every type assertion states, in a `SAFETY:` comment,
 * the invariant TypeScript cannot check. Vendored on purpose (anti-slop has no npm package);
 * see UPSTREAM.md for where it came from and how to update it.
 */
export default eslintCompatPlugin({
  meta: { name: "anti-slop" },
  rules: {
    "require-safety-comment-for-type-assertion": requireSafetyCommentForTypeAssertionRule,
  },
});
