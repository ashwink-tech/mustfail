'use strict';
// What the user says mustfail gets wrong about their API: which calls save, sign in or only read, and which fields name a
// record. shared.js asks here before it guesses. The command reads the file (cli/project.js); the workers get it as a
// variable.
const FILE = 'mustfail.config.json';
const CALLS = ['save', 'read', 'login'], FIELDS = ['id', 'value'];

let rules = { calls: [], fields: new Map() };

const PLAIN = /[.*+?^${}()|[\]\\]/g;
// "POST /api/orders/*": * is one part of the path, or a piece of one; ** is any number of parts. ":id" is how a report
// prints a part that changes, so a name copied from there works.
function pathPattern(path) {
  const parts = path.replace(/^\/+|\/+$/g, '').split('/').map(part => (part === '**' ? '.*' : part.replace(/:(id|n)\b/g, '*').split('*').map(s => s.replace(PLAIN, '\\$&')).join('[^/]*')));
  return new RegExp(`^/*${parts.join('/').replace(/\/\.\*$/, '(/.*)?')}/*$`);
}
function callRule(name, kind) {
  const [, method, rest] = /^(\S+)\s+(\S+)$/.exec(name.trim()) || [];
  if (/^graphql$/i.test(method || '')) return { name, kind, operation: rest };
  if (!method || !/^[A-Za-z]+$/.test(method) || !rest.startsWith('/')) throw new Error(`"${name}" is no call. Write it as "POST /api/orders" or "GraphQL CreateOrder", without the server's address.`);
  return { name, kind, method: method.toUpperCase(), path: pathPattern(rest) };
}
const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);

/** Checks what the file holds and makes it apply. Throws with what is wrong; a mistake left unsaid would look like a guess
 * mustfail still gets wrong. */
function setCorrections(data) {
  if (!isObject(data)) throw new Error('it must hold an object, such as { "calls": { "POST /api/search": "read" } }.');
  const extra = Object.keys(data).find(k => !['calls', 'fields'].includes(k));
  if (extra) throw new Error(`"${extra}" is not a setting. There are "calls" and "fields".`);
  const { calls = {}, fields = {} } = data;
  for (const [what, given, kinds] of [['calls', calls, CALLS], ['fields', fields, FIELDS]]) {
    if (!isObject(given)) throw new Error(`"${what}" must hold an object.`);
    for (const [name, kind] of Object.entries(given)) if (!kinds.includes(kind)) throw new Error(`"${name}" is ${JSON.stringify(kind)}. A ${what.slice(0, -1)} is ${kinds.map(k => `"${k}"`).join(', ').replace(/, ([^,]+)$/, ' or $1')}.`);
  }
  rules = { calls: Object.entries(calls).map(([name, kind]) => callRule(name, kind)), fields: new Map(Object.entries(fields)) };
  return { calls: rules.calls.length, fields: rules.fields.size };
}

const matches = (rule, method, path, operation) => (rule.operation ? rule.operation === operation : !operation && rule.method === method && rule.path.test(path));
/** 'save', 'read' or 'login' when the user said what a call is. The first rule that matches counts. */
function callKind(method, path, operation) {
  if (!rules.calls.length) return undefined;
  return rules.calls.find(rule => matches(rule, method, path, operation))?.kind;
}
/** 'id' or 'value' when the user said what a field is. */
const fieldKind = name => rules.fields.get(name);
/** The rules none of these calls match: [{ method, path, operation }]. */
const unusedCalls = calls => rules.calls.filter(rule => !calls.some(c => matches(rule, c.method, c.path, c.operation))).map(rule => rule.name);

module.exports = { FILE, setCorrections, callKind, fieldKind, unusedCalls };
