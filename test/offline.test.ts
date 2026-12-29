// No test reaches the network (test/offline.ts): what would, in the test's
// own process or in Callboard's, fails at once, whatever the network does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { spawnSync } from '../src/spawn.ts';
import { setup } from './helpers.ts';
import { noSockets } from './sockets.ts';

test('git that would contact github.com is refused before it tries, in the test\'s process and in Callboard\'s', (t) => {
  const e = setup(t);
  for (const [whose, env] of [['the test\'s', process.env], ['Callboard\'s', e.env]] as const) {
    for (const [url, protocol] of [['https://github.com/acme/demo.git', 'https'], ['git@github.com:acme/demo.git', 'ssh']] as const) {
      const r = spawnSync('git', ['ls-remote', url], { cwd: e.repo, env, encoding: 'utf8' });
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, new RegExp(`transport '${protocol}' not allowed`), `${whose} git, ${url}`);
    }
    assert.equal(spawnSync('git', ['ls-remote', e.repo], { cwd: e.repo, env, encoding: 'utf8' }).status, 0, 'a repository on this machine is in reach');
  }
});

test('any other program that would reach the network is sent to a proxy that refuses it at once', async (t) => {
  if (noSockets(t)) return;
  const e = setup(t);
  for (const env of [process.env, e.env]) {
    const proxies = new Set(['https_proxy', 'HTTPS_PROXY', 'http_proxy', 'HTTP_PROXY', 'all_proxy', 'ALL_PROXY'].map((k) => env[k]));
    assert.equal(proxies.size, 1, [...proxies].join(', '));
    const url = new URL([...proxies][0] ?? 'none:');
    assert.equal(url.hostname, '127.0.0.1');
    const code = await new Promise<string>((done) => {
      const s = connect(Number(url.port), url.hostname, () => {
        s.destroy();
        done('connected');
      });
      s.on('error', (err: NodeJS.ErrnoException) => done(err.code ?? ''));
    });
    assert.equal(code, 'ECONNREFUSED');
  }
});
