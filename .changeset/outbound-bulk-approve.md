---
"@ikenga/pkg-outbound": patch
---

Bulk approve sends what you see.

- A platform you switched off stays off when you open another draft, shows on the list row, and is left out by bulk approve too.
- Bulk approve saves unsaved edits and attaches the files shown before it sends. A draft that can't be saved is skipped with its error, and the others go on.
- The bulk bar says how many drafts will be sent and where.
- A draft that somebody else changes while you edit it, or during the countdown, is held back instead of being sent in its new form.
- Switching to Schedule or Sent no longer drops a running countdown, and Undo is available there too.
- Undo after a bulk approval restores the selection.
