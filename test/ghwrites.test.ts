// Which errors say that GitHub could not be reached, so that a publish is
// tried again by itself, and how long it waits; what GitHub answered is never
// one of them, since that is the developer's to see to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { retryPauseMs, unreachable } from '../src/core/ghwrites.ts';

test('an error that says GitHub was not reached is told from a refusal', () => {
  for (const line of [
    'error connecting to api.github.com',
    'Post "https://api.github.com/graphql": dial tcp 140.82.112.6:443: i/o timeout',
    'Get "https://api.github.com/user": dial tcp: lookup api.github.com: no such host',
    'Post "https://api.github.com/graphql": net/http: TLS handshake timeout',
    'ssh: connect to host github.com port 22: Connection timed out',
    'ssh: Could not resolve hostname github.com: Temporary failure in name resolution',
    "fatal: unable to access 'https://github.com/acme/demo.git/': Could not resolve host: github.com",
    "fatal: unable to access 'https://github.com/acme/demo.git/': Failed to connect to github.com port 443 after 21 ms: Couldn't connect to server",
    'read tcp 10.0.0.2:5000->140.82.112.6:443: read: connection reset by peer',
    'gh did not answer in 60 seconds',
  ]) assert.equal(unreachable(`warning: one\n${line}\nfatal: Could not read from remote repository.`), line);
  for (const line of [
    'GraphQL: Resource not accessible by integration (updatePullRequest)',
    'HTTP 403: API rate limit exceeded (https://api.github.com/graphql)',
    'HTTP 404: Not Found (https://api.github.com/repos/acme/demo)',
    'HTTP 502: Bad Gateway',
    'GraphQL: Pull request is closed (updatePullRequest)',
    'a pull request for branch "feat/demo" into branch "main" already exists:',
    '! [rejected] abc -> feat/demo (non-fast-forward)',
    'git@github.com: Permission denied (publickey).',
    'fatal: Could not read from remote repository.',
    'gh ended before it answered, so whether GitHub took it is not known',
    '',
  ]) assert.equal(unreachable(line), null, line);
});

test('the pauses double from a minute to half an hour', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 40].map((n) => retryPauseMs(n) / 60_000), [1, 2, 4, 8, 16, 30, 30, 30]);
});
