---
chaperone-cli: patch
---

JSX in an attribute after another attribute (`<Row open={false} icon={<b>Hi</b>} />`) no longer throws off the rules that read code: what followed could be read as text.
