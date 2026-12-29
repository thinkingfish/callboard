// Keeps tests off the network. Some repositories a test makes have an origin
// on github.com, and Callboard fetches from origins, so a run that reached
// the network took as long as the network did (3.9 s became 74.7 s while it
// was down), and depended on what GitHub said of made-up names.
//
// - Git speaks only to repositories on this machine: any other transport is
//   refused before a name is looked up (GIT_ALLOW_PROTOCOL).
// - Every other program that reads the usual proxy variables (gh, curl, a
//   version manager's node looking for updates) gets a proxy on a local port
//   nothing listens on (discard), which refuses it at once.
//
// test/run.ts gives this environment to every test file, and
// test/helpers.ts to its own process, for a file run without the runner. A
// test that needs another protocol says so: it sets GIT_ALLOW_PROTOCOL in
// the environment it runs the command with (e.env['GIT_ALLOW_PROTOCOL'] =
// 'file:https'), and the proxy variables if it means to leave the machine.
// Its name does not end in .test.ts, so the suite does not run it.

const NOWHERE = 'http://127.0.0.1:9';

/** Puts env off the network, and returns it. */
export function offline(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  env['GIT_ALLOW_PROTOCOL'] = 'file';
  for (const k of ['http_proxy', 'https_proxy', 'all_proxy']) env[k] = env[k.toUpperCase()] = NOWHERE;
  env['no_proxy'] = env['NO_PROXY'] = 'localhost,127.0.0.1,::1';
  return env;
}
