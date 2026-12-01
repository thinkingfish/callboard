# M1 report

The kickoff letter (`docs/kickoff-m1.md`) asked for an M1 report. Its
content now lives in the [engineering journal](journal/README.md), which
records each effort with its evidence:

- [Callboard M1 core](journal/2026-11-28-m1-core.md): the shadow-test
  results, automatic delivery observed live, what was observed live versus
  simulated, open decisions, and side effects outside the repository.
- [Paseo as the runtime adapter](journal/2026-11-28-paseo-adapter.md):
  the Paseo findings.
- [Close a task](journal/2026-11-28-close-task.md): the live closes.

The design choices are in [design-m1.md](design-m1.md), and the commands
to reproduce the demo are in [demo-m1.md](demo-m1.md). The full report as
last written is in Git history: `git show c9f9825:docs/report-m1.md`.

The shadow review commands this report used (`callboard shadow list`,
`mark`, `unmark`, `review`, and `report`) and the console's shadow view
were removed on 2026-11-30; relaying is now `callboard relay show|done`.
