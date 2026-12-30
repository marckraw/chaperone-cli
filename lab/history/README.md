# What the lab measured

`npm run lab:history` prints these files as tables. Lines are only ever added.

- `runs.jsonl`: what Chaperone catches on each app, its false alarms and its speed. Since #62 also how long the same check takes again, with nothing changed and after an edit.
- `comparisons.jsonl`: two versions on the same rules, without their exceptions. "Only before" is a finding that was lost.
- `comments.jsonl`: the comments Chaperone finds, next to those TypeScript's own parser finds. Both numbers should be 0.

A commit that ends in `-dirty` is the one named, plus the results being written. Most are from a branch, and became one commit on `master` when it was merged.

## Why the findings differ

One line for each step, checked on every app when it was recorded.

| Step | Lost | New | Why |
|---|---|---|---|
| #84 `only-in` | none | yes | `node:fs` covers `node:fs/promises` too, and every place in a file is reported, not only the first |
| #86 `layers` | none | none | |
| #89 `files` | none | yes | Text in a comment doesn't count as having it. With `"in": "file"` there is no difference |
| #93 `no-repeats` | none | none | |
| #94 `package-json` | none | none | |
| #88 modules stay apart | none | none | Only in a layer with `modules` and `mayUse`, which no app's rules have yet |
| #71 presets with settings | none | none | |
| #98 JSX in attributes | none | none | One file is read right now, and no rule had anything to say there |
| #97 no comments | none | none | |
| #72 presets for tools and packages | none | none | usedby's own copies became `chaperone/cli` and `chaperone/npm-package`, which also catch `const { env } = process` |
| #73 `init` suggests presets | none | none | |
| 0.15.0 to all of these | text in comments only | all of the above | #61: rules about code skip comments. With `"in": "file"` nothing is lost |
