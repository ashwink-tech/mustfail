'use strict';
// How every command ends early: `fail(message)` for anything the user can put right. The CLI prints the message alone
// (no stack) and exits with 2.
class Stop extends Error {}
function fail(msg) { throw new Stop(msg); }

module.exports = { Stop, fail };
