# callboard
We all come together to put on a show.

Callboard coordinates local coding-agent sessions (Claude Code and Codex)
across initiatives. Milestone 1 removes the manual relay in a
review-exchange loop:

- it predicts whose turn it is from the review thread and the role
  assignments (shadow mode);
- it launches author–reviewer pairs in tmux under each client's bound
  profiles after one explicit Start;
- once you turn delivery on, it hands off to idle, verified sessions;
- it pauses for your decisions and stops at convergence.

```sh
npm install && export PATH=$PWD/bin:$PATH
callboard help
callboard status && callboard attention
```

- [Reproducing the M1 demo](docs/demo-m1.md) · [Follow a docs request](docs/demo-m1.md#follow-a-docs-request)
- [Design choices](docs/design-m1.md)
- [Engineering journal](docs/journal/README.md): one record per effort
- [Runtime adapter evaluation](docs/adapter-evaluation.md)
- [Kickoff letter](docs/kickoff-m1.md) · [Requirements](docs/requirements-m1.md)
- [Conventions for agents](AGENTS.md)
