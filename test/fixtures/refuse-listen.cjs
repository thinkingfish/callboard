// Loaded first (node --require) by test/sockets.test.ts into a runner: every
// listen fails with the error RUNNER_LISTEN names, as an agent's sandbox
// fails it with EPERM.
'use strict';
const net = require('node:net');

const code = process.env.RUNNER_LISTEN;
if (code) {
  net.Server.prototype.listen = function () {
    process.nextTick(() => this.emit('error', Object.assign(new Error(`listen ${code}: refused by the test`), { code, syscall: 'listen' })));
    return this;
  };
}
