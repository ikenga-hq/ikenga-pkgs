---
'@ikenga/skill-akuko': minor
---

Project metrics and a production report. Every project folder can keep an append-only `metrics.jsonl` (stage start and end, decisions with their review round, spend, renders), kept in step from the spend ledger, the folded decisions and the stage states; writing it never blocks or fails an action. `/akuko status --report` writes a one-page `production-report.html`: cost per finished minute, hours per stage, review rounds per unit, regenerations and cap hits. Nothing in `akuko.json` changes and the report names no one.
