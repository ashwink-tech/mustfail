'use strict';
// Colour for the terminal. Off when the output is a file or a pipe, where NO_COLOR is set (no-color.org: to anything
// but an empty string), and on a terminal that cannot show it.
const wantsColour = (stream = process.stdout, env = process.env) => !!stream.isTTY && !env.NO_COLOR && env.TERM !== 'dumb';

const wrap = code => s => `\u001b[${code}m${s}\u001b[39m`;
const same = s => String(s);
const plain = { red: same, green: same };
const colours = { red: wrap(31), green: wrap(32) };
/** What to paint with: { red, green }, each from text to text. */
const painter = on => (on ? colours : plain);

module.exports = { wantsColour, painter, plain };
