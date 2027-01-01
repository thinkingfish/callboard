// Which errors say that GitHub could not be reached, so that a publish is
// tried again by itself, and how long it waits; what GitHub answered is never
// one of them, since that is the developer's to see to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unreachable } from '../src/core/ghwrites.ts';
import { pauseMs } from '../src/core/again.ts';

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

test('a connection that broke off counts as not reached, though GitHub may have done the write', () => {
  for (const line of [
    // gh, whose HTTP client is Go's
    'Get "https://api.github.com/repos/acme/demo/git/ref/heads/main": unexpected EOF',
    'Post "https://api.github.com/graphql": EOF',
    'unexpected EOF',
    'Post "https://api.github.com/graphql": write tcp 10.0.0.2:5000->140.82.112.6:443: write: broken pipe',
    'Post "https://api.github.com/graphql": http2: server sent GOAWAY and closed the connection; LastStreamID=1, ErrCode=NO_ERROR, debug=""',
    'Post "https://api.github.com/graphql": http2: client connection lost',
    'Post "https://api.github.com/graphql": http2: timeout awaiting response headers',
    'Get "https://api.github.com/user": net/http: timeout awaiting response headers',
    'Get "https://api.github.com/user": http: server closed idle connection',
    'Get "https://api.github.com/user": net/http: HTTP/1.x transport connection broken: malformed HTTP response',
    'Get "https://api.github.com/user": read tcp 10.0.0.2:5000->140.82.112.6:443: use of closed network connection',
    'Post "https://api.github.com/graphql": stream error: stream ID 1; INTERNAL_ERROR; received from peer',
    // git over HTTPS, whose client is curl
    "fatal: unable to access 'https://github.com/acme/demo.git/': Error in the HTTP2 framing layer",
    "fatal: unable to access 'https://github.com/acme/demo.git/': Stream error in the HTTP/2 framing layer",
    "fatal: unable to access 'https://github.com/acme/demo.git/': Empty reply from server",
    "fatal: unable to access 'https://github.com/acme/demo.git/': OpenSSL SSL_connect: SSL_ERROR_SYSCALL in connection to github.com:443",
    "fatal: unable to access 'https://github.com/acme/demo.git/': Send failure: Broken pipe",
    "fatal: unable to access 'https://github.com/acme/demo.git/': Failure when receiving data from the peer",
    "fatal: unable to access 'https://github.com/acme/demo.git/': transfer closed with outstanding read data remaining",
    "fatal: unable to access 'https://github.com/acme/demo.git/': Resolving timed out after 10000 milliseconds",
    "fatal: unable to access 'https://github.com/acme/demo.git/': GnuTLS recv error (-110): The TLS connection was non-properly terminated.",
    'error: RPC failed; curl 92 HTTP/2 stream 5 was not closed cleanly: CANCEL (err 8)',
    'error: RPC failed; curl 18 transfer closed with 12 bytes remaining to read',
    // ssh
    'Connection closed by 140.82.112.4 port 22',
    'Connection to github.com closed by remote host.',
    'kex_exchange_identification: Connection closed by remote host',
    'client_loop: send disconnect: Broken pipe',
    'Timeout, server github.com not responding.',
    'fatal: the remote end hung up unexpectedly',
  ]) {
    assert.equal(unreachable(`warning: one\n${line}\nfatal: Could not read from remote repository.`), line);
    assert.equal(unreachable(line), line, 'as it is kept');
  }
});

test('a 408, 499, 502, 503, or 504 with no message of GitHub\'s own came from the way there, and is no answer to the write', () => {
  const PAGE = '"<html>\\r\\n<head><title>502 Bad Gateway</title></head>\\r\\n<body><center><h1>502 Bad Gateway</h1></center></body>\\r\\n</html>\\r\\n"';
  const own = '"{\\"message\\":\\"Server Error\\"}"';
  for (const line of [
    // gh pr edit and the other writes, whose GraphQL client prints the body as Go quotes it
    'non-200 OK status code: 499  body: ""',
    ...['408 Request Timeout', '502 Bad Gateway', '503 Service Unavailable', '504 Gateway Timeout'].flatMap((x) => [`non-200 OK status code: ${x} body: ""`, `non-200 OK status code: ${x} body: ${PAGE}`]),
    // gh's other calls: the status alone, or, where the answer is no JSON, the status line in place of a message
    'HTTP 499 (https://api.github.com/graphql)',
    'HTTP 408: 408 Request Timeout (https://api.github.com/graphql)',
    'gh: HTTP 408',
    'HTTP 499: 499  (https://api.github.com/graphql)',
    'HTTP 502: 502 Bad Gateway (https://api.github.com/graphql)',
    'HTTP 503: 503 Service Unavailable (https://api.github.com/graphql)',
    'HTTP 504: 504 Gateway Timeout (https://api.github.com/graphql)',
    'gh: HTTP 504',
    // git, which prints no body
    "fatal: unable to access 'https://github.com/acme/demo.git/': The requested URL returned error: 502",
    'error: RPC failed; HTTP 504 curl 22 The requested URL returned error: 504',
  ]) assert.equal(unreachable(line), line);
  for (const line of [
    ...['408 Request Timeout', '499', '502 Bad Gateway', '503 Service Unavailable', '504 Gateway Timeout'].map((x) => `non-200 OK status code: ${x} body: ${own}`),
    'non-200 OK status code: 401 Unauthorized body: "{\\"message\\":\\"Bad credentials\\"}"',
    'non-200 OK status code: 403 Forbidden body: ""',
    'non-200 OK status code: 422 Unprocessable Entity body: ""',
    'non-200 OK status code: 500 Internal Server Error body: ""',
    'HTTP 408: Server Error (https://api.github.com/graphql)',
    'HTTP 502: Server Error (https://api.github.com/graphql)',
    'HTTP 422: Validation Failed (https://api.github.com/repos/acme/demo/pulls)',
    'gh: Server Error (HTTP 502)',
    'gh: Not Found (HTTP 404)',
    'HTTP 500: 500 Internal Server Error (https://api.github.com/graphql)',
    "fatal: unable to access 'https://github.com/acme/demo.git/': The requested URL returned error: 500",
  ]) assert.equal(unreachable(line), null, line);
});

test('a push that took too long to arrive (408) is a broken connection, by the line that says so', () => {
  const said = 'error: RPC failed; HTTP 408 curl 22 The requested URL returned error: 408';
  const error = `${said}\nfatal: the remote end hung up unexpectedly`;
  assert.equal(unreachable(error), said);
  assert.equal(unreachable(error.replace('\n', ' ')), error.replace('\n', ' '), 'on one line, as a push keeps it');
});

test('what git prints after GitHub refused a push is no broken connection', () => {
  for (const error of [
    'error: RPC failed; HTTP 403 curl 22 The requested URL returned error: 403\nsend-pack: unexpected disconnect while reading sideband packet\nfatal: the remote end hung up unexpectedly',
    'error: RPC failed; HTTP 413 curl 22 The requested URL returned error: 413\nfatal: the remote end hung up unexpectedly',
    'git@github.com: Permission denied (publickey).\nfatal: the remote end hung up unexpectedly',
    'ERROR: Repository not found.\nfatal: the remote end hung up unexpectedly',
    'remote: error: File big.bin is 120 MB; the upload stopped at unexpected EOF\n! [remote rejected] abc -> feat/demo (pre-receive hook declined)',
    "fatal: unable to access 'https://github.com/acme/demo.git/': The requested URL returned error: 403",
    'fatal: the remote end hung up upon initial contact',
  ]) {
    assert.equal(unreachable(error), null, error);
    assert.equal(unreachable(error.replaceAll('\n', ' ')), null, 'on one line, as a push keeps it');
  }
});

test('while GitHub cannot be reached the pauses double from a minute to half an hour, with no end; after any other failure there are three', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 40].map((n) => pauseMs('unreachable', n)! / 60_000), [1, 2, 4, 8, 16, 30, 30, 30]);
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => pauseMs('other', n)), [300_000, 1_800_000, 7_200_000, null, null]);
});
