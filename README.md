# callboard
We all come together to put on a show.

Callboard coordinates local coding-agent sessions (Claude Code and Codex)
across initiatives. Milestone 1 removes the manual relay in a
review-exchange loop:

- it predicts whose turn it is from the review thread and the role
  assignments;
- it launches author–reviewer pairs in tmux under each workspace's bound
  profiles after one explicit Start;
- it hands off to idle, verified sessions: new initiatives are delivered
  by default, and in shadow mode (`callboard delivery off <initiative>`,
  or `delivery.default shadow`) you paste its prompts instead;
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

## License

Licensed under either of

- Apache License, Version 2.0 ([LICENSE-APACHE](LICENSE-APACHE))
- MIT license ([LICENSE-MIT](LICENSE-MIT))

at your option.

Unless you explicitly state otherwise, any contribution intentionally
submitted for inclusion in the work by you, as defined in the Apache-2.0
license, shall be dual licensed as above, without any additional terms or
conditions.
