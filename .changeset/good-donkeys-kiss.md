---
chaperone-cli: patch
---

A baselined file that gets worse now fails when its count rule has a custom message: file-contract maxLines, minLines and maxExports, and react-component-count. The baseline fingerprints the rule's own message, which has the count, and check still shows the custom message. Entries written by 0.14.2 or older still match, so an unchanged file keeps passing, but check reports them as not recording the count; run `chaperone baseline` to record it.
