import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { PRESETS } from '../shared/presets.ts';
import { ar, arPatterns } from '../web/src/ar.ts';

const unquote = (s: string) => s.slice(1, -1).replace(/\\'/g, "'");
const text = String.raw`'(?:[^'\\]|\\.)*'`;
const code = globSync('web/src/**/*.{ts,tsx}').filter(f => !f.endsWith('ar.ts')).map(f => readFileSync(f, 'utf8')).join('\n');

test('every phrase on the screens has Arabic', () => {
  const keys = new Set<string>(Object.values(PRESETS).flatMap(p => [p.label, p.hint, ...p.options]));
  for (const m of code.matchAll(new RegExp(String.raw`\bt\((${text})`, 'g'))) keys.add(unquote(m[1]));
  // t(a ? 'x' : 'y') and t({ key: 'x' }[k])
  for (const m of code.matchAll(/\bt\(([^'()]*(?:\([^()]*\)[^'()]*)*\?[^()]*)\)/g)) for (const x of m[1].matchAll(new RegExp(String.raw`[?:]\s*(${text})`, 'g'))) keys.add(unquote(x[1]));
  for (const m of code.matchAll(/\bt\((\{[^}]*\})/g)) for (const x of m[1].matchAll(new RegExp(`:\\s*(${text})`, 'g'))) keys.add(unquote(x[1]));
  // Lists that are translated where they are shown
  for (const m of code.matchAll(/(?:label|hint): ('(?:[^'\\]|\\.)*')/g)) keys.add(unquote(m[1]));
  for (const m of code.matchAll(/^const (?:LABEL|KIND|ROLE|REASONS|FEATURE)\b.*?=\s*(\{[\s\S]*?\};|\[.*?\];)/gm)) for (const x of m[1].matchAll(/'((?:[^'\\]|\\.)*[A-Z ](?:[^'\\]|\\.)*)'/g)) keys.add(x[1]);
  for (const m of code.matchAll(/\['\w+', '([A-Z][^']*)'\]/g)) keys.add(m[1]); // ['out', 'Took money out']
  const missing = [...keys].filter(k => /[a-z]/i.test(k) && !(k in ar));
  assert.deepEqual(missing, []);
  assert.ok(keys.size > 350, `only ${keys.size} phrases were found`);
});

test('Arabic keeps every {name} and {amount} of the English', () => {
  const holes = (s: string) => [...s.matchAll(/\{\w+\}/g)].map(m => m[0]).sort().join();
  assert.deepEqual(Object.entries(ar).filter(([en, x]) => holes(en) !== holes(x)).map(([en]) => en), []);
});

test('what the server says to people has Arabic', () => {
  const server = globSync('server/*.ts').filter(f => !f.includes('demo')).map(f => readFileSync(f, 'utf8')).join('\n');
  const missing: string[] = [];
  for (const m of server.matchAll(/new Problem\(('(?:[^'\\]|\\.)*'|`[^`]*`)/g)) {
    const s = unquote(m[1]).replace(/\$\{[^}]*\}/g, 'X');
    if (!(s in ar) && !arPatterns.some(([re]) => re.test(s))) missing.push(s);
  }
  assert.deepEqual(missing, []);
});
