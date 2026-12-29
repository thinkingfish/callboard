// Loaded first (node --require) by test/sockets.test.ts into a runner: every
// listen fails with the error RUNNER_LISTEN names, as an agent's sandbox
// fails it with EPERM; two, as EPERM,EMFILE, are for a Unix socket and a
// port.
'use strict';
const net = require('node:net');

const [unix, tcp = unix] = (process.env.RUNNER_LISTEN ?? '').split(',');
if (unix) {
  net.Server.prototype.listen = function (at) {
    const code = at && at.path !== undefined ? unix : tcp;
    process.nextTick(() => this.emit('error', Object.assign(new Error(`listen ${code}: refused by the test`), { code, syscall: 'listen' })));
    return this;
  };
}
