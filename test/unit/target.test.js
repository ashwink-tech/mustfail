'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { isLocalUrl, remoteWrites } = require('../../lib/target');

test('isLocalUrl: this machine by any of its names, and nothing else', () => {
  for (const u of ['http://localhost:3000', 'http://app.localhost', 'http://127.0.0.1', 'http://127.0.1.1:80', 'http://[::1]:3000', 'http://0.0.0.0:1']) assert.equal(isLocalUrl(u), true, u);
  for (const u of ['https://staging.example.com', 'http://192.168.1.4', 'http://localhost.example.com', 'http://127.0.0.1.example.com', 'http://web:3000']) assert.equal(isLocalUrl(u), false, u);
});

const at = (key, o = {}) => ({ key, url: key.split(' ')[1].split('#')[0], write: true, status: 201, real: 1, ...o });
const writes = (...endpoints) => remoteWrites([{ traffic: { endpoints } }, { traffic: { endpoints } }, {}]);

test('remoteWrites: saves that reached another machine, each named once', () => {
  assert.deepEqual(writes(at('POST https://api.example.com/tasks'), at('DELETE https://api.example.com/tasks/:id', { status: 204 }), at('POST https://api.example.com/graphql#CreateTask', { status: 200 })),
    ['POST /tasks at https://api.example.com', 'DELETE /tasks/:id at https://api.example.com', 'GraphQL CreateTask at https://api.example.com']);
});

test('remoteWrites: not local saves, reads, logins, telemetry, searches or responses the test mocked', () => {
  assert.deepEqual(writes(at('POST http://localhost:3000/tasks'), at('GET https://api.example.com/tasks', { write: false }), at('POST https://api.example.com/login', { auth: true }),
    at('POST https://t.example.com/tasks', { telemetry: true }), at('POST https://search.example.com/query', { status: 200 }), at('POST https://api.example.com/tasks', { mocked: true, real: 0 })), []);
});
