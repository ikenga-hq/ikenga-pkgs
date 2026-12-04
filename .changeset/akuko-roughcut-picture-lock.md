---
'@ikenga/skill-akuko': minor
---

A reviewable rough cut and picture lock. On the master clock the rough cut is now placed by the export's own plan, so every shot and card sits on the same frame as in the FCPXML, with approved cards and lip-syncs cut in. `assemble roughcut` renders the project's cut and records it as one review unit, `roughcut`, at pending-review: only a person approves it or sends it back, and a render never replaces a cut someone is reviewing or has approved. `assemble send-back` returns one shot's picture to its own stage in the person's words; the next render re-renders only that span and says what changed. `assemble lock` records picture lock only on the person's exact words "lock picture", on the approved rough cut, and the lock stops being in force when the cut changes.
