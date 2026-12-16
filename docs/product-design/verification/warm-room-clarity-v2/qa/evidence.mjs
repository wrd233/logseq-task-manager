import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, unlinkSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import console from 'node:console';
import process from 'node:process';
export { wait };
assert.equal(process.versions.node.split('.')[0], '20');
assert.ok(process.env.QA_PW, 'QA_PW must point to an external playwright/index.mjs');
export const { chromium } = await import(pathToFileURL(resolve(process.env.QA_PW)));
export const before = process.argv.includes('--before');
export const out = mkdtempSync('/private/tmp/tc06-' + (before ? 'before-' : 'after-'));
mkdirSync(join(out, 'screens'), { mode: 0o700 });
console.log('Evidence:', out);
const checks = [], shots = [], actions = [];
const now = () => new Date().toISOString();
const digest = b => createHash('sha256').update(b).digest('hex');
export function log(action, detail) {
  const entry = { at: now(), action, detail };
  actions.push(entry);
  writeFileSync(join(out, 'actions.ndjson'), JSON.stringify(entry) + '\n', { flag: 'a' });
}
export function check(label, ok, proof) {
  const row = { label, ok: !!ok, proof };
  checks.push(row);
  log('check', row);
  console.log(ok ? 'ok' : 'FAIL', label, ok ? '' : JSON.stringify(proof)?.slice(0, 330));
}
export async function shot(page, name) {
  assert.match(name, /^[a-zA-Z0-9_-]+$/);
  assert.ok(!shots.some(s => s.name === name));
  const at = now();
  const bytes = await page.screenshot({ type: 'png', scale: 'css', timeout: 9000 });
  const tmp = join(out, name + '.png');
  writeFileSync(tmp, bytes, { flag: 'wx' });
  const img = execFileSync('cwebp', ['-quiet', '-q', '90', '-m', '4', tmp, '-o', '-'], { maxBuffer: 5e6 });
  unlinkSync(tmp);
  writeFileSync(join(out, 'screens', name + '.webp'), img, { flag: 'wx' });
  const row = { at, name, sha256: digest(img), length: img.length };
  shots.push(row);
  log('screen', row);
}
export async function click(locator, delay = 260) {
  const el = locator.first();
  await el.waitFor({ state: 'visible' });
  log('click', await el.evaluate(n => ({ text: n.innerText?.slice(0, 95), title: n.title, label: n.getAttribute('aria-label') })));
  await el.click();
  await wait(delay);
}
export function finish(extra = {}) {
  const failed = checks.filter(c => !c.ok);
  const result = { before, node: process.version, ...extra, checks, screens: shots };
  writeFileSync(join(out, 'result.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify({ checks: checks.length, failed: failed.length, screens: shots.length, actions: actions.length }));
  if (!before && failed.length)
    process.exitCode = 1;
}
