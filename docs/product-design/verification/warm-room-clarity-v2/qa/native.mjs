/* global document, getComputedStyle, innerHeight, innerWidth, fetch */
import assert from 'node:assert/strict';
import { existsSync as exists, readFileSync as read, realpathSync as real, readdirSync, writeFileSync as write } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { URL } from 'node:url';
import console from 'node:console';
import { before, check, chromium, click, finish, log, shot, wait } from './evidence.mjs';
const lab = real(process.env.QA_LAB);
assert.match(lab, /^\/private\/tmp\/tc06-host-[A-Za-z0-9]{6}$/);
const root = join(lab, 'tmp/logseq-sandbox');
const file = path => {
  const target = join(root, path);
  assert.equal(real(target), target);
  assert.ok(target.startsWith(root + '/'));
  return read(target, 'utf8');
};
const json = path => JSON.parse(file(path));
const meta = json('sandbox.json');
assert.equal(meta.root, root);
for (const path of ['app', 'home', 'profile', 'graph', 'evidence']) {
  assert.ok(meta[path].startsWith(root + '/'));
  assert.equal(real(meta[path]), meta[path]);
}
const verifyGraph = () => {
  assert.equal(json('channel/stage-workspace.json').graphPath, meta.graph);
  assert.deepEqual(json('channel/work-catalog.json').graphs.map(g => g.graphId.split('graph:logseq_local_')[1]), [meta.graph]);
};

async function control(cmd) {
  assert.ok(['online', 'offline', 'relaunch', 'stop'].includes(cmd));
  const key = cmd + ' ' + Date.now();
  write(join(root, 'control'), key);
  log('host', cmd);
  if (cmd === 'stop')
    return;
  for (let i = 0; i < 95; i++) {
    await wait(130);
    if (exists(join(root, 'ack')) && file('ack') === key)
      return;
  }
  throw Error('Host did not acknowledge ' + cmd);
}
if (process.argv.includes('--stop')) {
  await control('stop');
  process.exit(0);
}
let browser, p, f, owned;
const visible = (frame, selector) => frame.locator(selector).first().isVisible();
const text = (frame, label) => frame.getByText(label, { exact: true }).first();
const body = frame => frame.locator('body').innerText();
const host = (label, delay) => click(text(p, label), delay);
const plugin = (label, delay) => click(text(f, label), delay);
const ss = name => shot(p, name);
const press = async (key, count = 1) => {
  log('key', { key, count });
  for (let i = 0; i < count; i++)
    await p.keyboard.press(key, { delay: 19 });
};
const type = async (value) => { log('insertText', value); await p.keyboard.insertText(value); };

async function settle(condition, label, ms = 5600) {
  const until = Date.now() + ms;
  do {
    if (await condition())
      return;
    await wait(90);
  } while (Date.now() < until);
  throw Error('Timed out waiting for ' + label);
}

async function connect() {
  owned = json('evidence/owned.json');
  // The owned child has a PID before Electron finishes booting. Check
  // its isolation report before connecting to anything, even on a cold run.
  await settle(() => exists(join(root, 'evidence/isolation-runtime.json')), 'isolated profile', 25000);
  const iso = json('evidence/isolation-runtime.json');
  assert.equal(owned.pid, iso.pid);
  assert.equal(iso.home, meta.home);
  assert.equal(iso.osHome, meta.home);
  assert.equal(iso.userData, meta.profile);
  const endpoint = 'http://127.0.0.1:' + Number(owned.port);
  const ownedURL = url => decodeURIComponent(url).includes(meta.app + '/Contents/');
  await settle(async () => {
    const response = await fetch(endpoint + '/json/list', { redirect: 'error' }).catch(() => null);
    if (!response?.ok) return false;
    const deck = await response.json();
    return deck.some(t => t.type === 'page' && ownedURL(t.url));
  }, 'owned desktop page', 25000);
  browser = await chromium.connectOverCDP(endpoint, { timeout: 7000 });
  p = browser.contexts().flatMap(c => c.pages()).find(tab => ownedURL(tab.url()));
  assert.ok(p);
  p.setDefaultTimeout(4900);
  const client = await p.context().newCDPSession(p);
  await client.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  p.on('response', response => {
    const url = new URL(response.url());
    if (url.hostname === '127.0.0.1' && !url.pathname.endsWith('/wait'))
      log('http', { path: url.pathname, status: response.status() });
  });
  p.on('pageerror', e => log('pageerror', String(e.message).slice(0, 150)));
  await settle(async () => await text(p, 'Choose a folder').isVisible() || await visible(p, '.journal-title, .page-title'), 'first boot', 25000);
  if (await text(p, 'Choose a folder').isVisible())
    await host('Choose a folder', 2000);
  await settle(() => exists(join(root, 'channel/stage-workspace.json')) && exists(join(root, 'channel/work-catalog.json')), 'isolated catalog', 15000);
  verifyGraph();
  const dark = () => p.evaluate(() => document.body.classList.contains('dark-theme') || document.documentElement.dataset.theme === 'dark');
  if (!await dark()) {
    await press('t', 2);
    await wait(450);
  }
  assert.ok(await dark(), 'Logseq must run in dark mode');
  f = await p.locator('iframe#task-copilot-vnext_iframe').elementHandle().then(el => el.contentFrame());
  assert.ok(f);
  log('isolation', { graph: true, app: true, profile: true, osHome: true, logseq: owned.logseqVersion, pluginSHA256: owned.pluginSHA256, viewport: await p.evaluate(() => [innerWidth, innerHeight]) });
}

async function isOpen() {
  return p.evaluate(() => {
    const el = document.getElementById("task-copilot-vnext_iframe");
    const r = el.getBoundingClientRect();
    return !!(r.width && r.height) && el === document.elementFromPoint(r.left + r.width * 0.75, r.top + r.height * 0.38);
  });
}

async function openPanel() {
  if (await isOpen())
    return;
  if (!await visible(p, '[title="打开工作台"]')) {
    await p.mouse.click(1248, 24);
    await wait(260);
  }
  await click(p.locator('[title="打开工作台"]'));
}

async function closePanel() {
  if (await isOpen() && await visible(f, '.wb-navigation-close'))
    await click(f.locator('.wb-navigation-close'));
}

async function search(title) {
  await openPanel();
  await plugin('找工作');
  const input = f.locator('[placeholder="搜索工作或笔记"]');
  await input.fill(title);
  log('search', title);
  await click(f.locator('.wb-search-entry[title="' + title + '"]'), 530);
}

async function caret() {
  return p.evaluate(() => {
    const el = document.activeElement;
    return { id: el.id, block: el.closest('.ls-block[blockid]')?.getAttribute('blockid'), value: el.value, selection: [el.selectionStart, el.selectionEnd], label: el.getAttribute('aria-label'), native: el.matches('textarea.uniline-block') };
  });
}

async function release() {
  await press('Escape');
  await wait(140);
  await p.mouse.click(60, 720);
  await wait(320);
}
const pageFile = title => file('graph/pages/' + title + '.md');
const editable = uuid => p.locator('.ls-block[blockid="' + uuid + '"] .block-content').first();
const uuid = (i, second = false) => '655a1001-1682-4a02-aa01-024303a96' + (second ? '1' : '0') + '0' + i;
const titles = ['潮位灯巡检', '南桥灯控', '栈桥切换方案', '数据归档', '值班小册', '胶片扫描'];
const noteText = ['等雨停后再看一次。', '请对比新旧灯罩的宽度。', '夜班签收后把扫描件补到附件。', '校验后请陈师傅复查。', '临时要开门。', '先拿到相机。'];

async function inputAt(i, offset, mode = 'write') {
  if (mode === 'write' || mode === 'retry') {
    let lease;
    await search(titles[i]);
    if (i === 0 && mode === 'write') {
      const reader = await f.evaluate(() => {
        const target = [...document.querySelectorAll('.wb-row')].find(n => n.innerText.includes('潮位灯提前亮起'));
        const top = target?.getBoundingClientRect().top ?? 0;
        const controls = [...document.querySelectorAll('button,a[href],summary,[role=button]')].filter(n => {
          const r = n.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && r.top < top && getComputedStyle(n).visibility !== 'hidden' && n.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
        });
        return { top, controls: controls.map(n => n.innerText), text: document.body.innerText.slice(0, 430) };
      });
      await p.mouse.move(14, 456);
      await wait(150);
      await ss('reader');
      if (!before && await visible(f, '.wb-work-meta')) {
        await click(f.locator('.wb-work-meta'));
        check('Metadata disclosure still exposes original properties', /PARA::/.test(await body(f)));
        await click(f.locator('.wb-work-meta'));
      }
      check('Reader keeps Journal and projects visible, without raw property preamble', reader.top > 0 && reader.controls.length < 12 && !/PARA::|Areas::|state::/.test(reader.text) && (await body(p)).includes('早班交接'), reader);
    }
    if (i === 0) {
      // During a cold graph switch Desktop can report a stale editor from
      // its prior welcome screen. Observe only; never overwrite a live draft.
      lease = await f.evaluate(async () => {
        const sdk = globalThis.logseq.Editor;
        const editor = await sdk.checkEditing();
        if (typeof editor !== 'string') return { editor };
        const saved = await sdk.getBlock(editor);
        const draft = await sdk.getEditingBlockContent().catch(() => undefined);
        return { editor, found: !!saved, kind: typeof draft, size: draft?.length,
          equal: typeof draft === 'string' && draft === saved?.content };
      });
      log('journal-editor-start', lease);
    }
    const writing = f.locator('.wb-write-entry');
    await click(writing, 0);
    const trace = [], start = Date.now();
    for (const ms of [0, 100, 250, 500, 900, 1500, 2500, 3000]) {
      await wait(Math.max(0, start + ms - Date.now()));
      trace.push({ ms: Date.now() - start, ...await p.evaluate(() => {
          const el = document.activeElement;
          return { tag: el.tagName, block: el.closest('.ls-block[blockid]')?.getAttribute('blockid'), route: decodeURIComponent(document.location.hash), editors: [...document.querySelectorAll('#main-content-container textarea')].filter(t => t.getClientRects().length).map(t => t.closest('.ls-block[blockid]')?.getAttribute('blockid')) };
        }), ...await f.evaluate(() => {
          const status = document.querySelector('.wb-status[data-writing-failure]') ?? [...document.querySelectorAll('.wb-status')].at(-1);
          return { status: status?.innerText?.slice(0, 160), reason: status?.dataset.writingFailure, writing: !!document.querySelector('.wb-writing-aside')?.getClientRects().length };
        }) });
    }
    log('writing', trace);
    const end = trace.at(-1);
    // On a fresh Desktop profile the welcome editor sometimes outlives the
    // graph change. Follow the actual on-screen instruction exactly once,
    // and only on our untouched synthetic graph with an empty editor buffer.
    if (!before && mode === 'write' && i === 0 && end.reason === 'editing-in-progress'
        && lease?.found === false && lease.kind === 'string' && lease.size === 0
        && !end.editors.length && end.route === '#/') {
      const tip = '确认左侧没有未保存的文字后，点一下正文、按 Esc，再试写作。';
      check('Orphaned welcome editor is not silently overridden', !end.writing && end.status.includes(tip), end);
      assert.ok(end.status.includes(tip));
      await ss('cold-welcome-editor');
      await closePanel();
      await click(p.locator('#main-content-container .ls-block[blockid] .block-content').first(), 450);
      assert.ok((await caret()).native);
      await release();
      return inputAt(i, offset, 'retry');
    }
    check('Writing stable: ' + titles[i], end.block === uuid(i) && end.tag === 'TEXTAREA' && end.writing && !end.reason, end);
  }
  else {
    await click(editable(uuid(i)), 380);
  }
  await settle(async () => { const value = await caret(); return value.native && value.block === uuid(i); }, 'project editor ' + uuid(i), 2500).catch(async (err) => {
    log('navigation-error', { reason: err.message, before });
    check('Write leaves real editor mounted: ' + titles[i], false, { message: err.message, status: await f.locator('.wb-status').last().innerText().catch(() => '') });
    await click(editable(uuid(i)), 400);
  });
  let c = await caret();
  if (!c.native || c.block !== uuid(i)) {
    log('wrong-native-target', c);
    throw Error('Writing did not open actual project body: ' + JSON.stringify(c));
  }
  const diff = c.selection[0] - offset;
  if (diff)
    await press(diff > 0 ? 'ArrowLeft' : 'ArrowRight', Math.abs(diff));
  c = await caret();
  assert.equal(c.block, uuid(i));
  assert.deepEqual(c.selection, [offset, offset]);
  return c;
}

async function note(i, { offset, existing = false, restoreDraft = false, switchToOther = false }) {
  const title = titles[i], textValue = noteText[i], marker = '【续写' + (i + 1) + '】';
  const name = existing ? 'existing' : switchToOther ? 'switch' : restoreDraft ? 'draft' : 'first-' + offset;
  const original = pageFile(title);
  assert.equal(original.includes('- 自由随记'), existing);
  const c = await inputAt(i, offset, existing ? 'body' : 'write');
  if (i === 0) {
    const right = await body(f);
    check('Writing no longer mirrors the full project text', !right.includes('潮位灯提前亮起'), right.slice(-390));
    if (!before && await visible(f, '.wb-writing-full')) {
      await ss('writing-aside');
      await click(f.locator('.wb-writing-full'), 350);
      const after = await caret();
      check('Compare full text preserves left block and offset', after.native && after.block === c.block && after.selection[0] === c.selection[0] && (await body(f)).includes('潮位灯提前亮起'), { c, after });
      if (!after.native)
        throw Error('Full text stole the editor');
      await type('复');
      await wait(90);
      const added = await caret();
      check('Comparison still writes into intended body', added.block === c.block && added.value === c.value.slice(0, offset) + '复' + c.value.slice(offset), added);
      await press('Backspace');
      await wait(220);
      assert.deepEqual((await caret()).selection, c.selection);
    }
  }
  await ss(name + '-start');
  await press('Control+Period');
  const box = p.locator('.tc-free-blind input');
  await box.waitFor();
  await type(textValue);
  if (restoreDraft) {
    const snapshot = async () => await p.evaluate(id => {
      const el = document.activeElement;
      const original = document.getElementById(id);
      const storage = document.defaultView.localStorage;
      const drafts = Object.keys(storage).filter(k => k.startsWith('tc/free-note/v1/')).map(k => [JSON.parse(k.slice('tc/free-note/v1/'.length)).at(-1), JSON.parse(storage.getItem(k)).map(d => d.text)]);
      return { tag: el.tagName, focusId: el.id, mounted: !!original?.isConnected, visible: !!original?.getClientRects().length, reading: el.value, drafts };
    }, c.id);
    await wait(410);
    const initial = await snapshot();
    await p.mouse.click(49, 655);
    const tapped = await snapshot();
    await wait(240);
    const settled = await snapshot();
    await press('Control+Period');
    await box.waitFor();
    await wait(850);
    log('draft-recall', { initial, tapped, settled, returned: await snapshot() });
    if (await box.inputValue() !== textValue && await visible(p, '[data-free-action=recover]'))
      await click(p.locator('[data-free-action=recover]'));
    check('Accidentally dismissed note reopens with draft', await box.inputValue() === textValue, await box.inputValue());
  }
  await ss(name + '-note');
  await press('Enter');
  const start = Date.now();
  await box.waitFor({ state: 'hidden' });
  if (switchToOther) {
    await editable(uuid(i, true)).click();
    log('choose second body', uuid(i, true));
  }
  const frames = [];
  for (const ms of [370, 1470, 3020]) {
    await wait(Math.max(0, start + ms - Date.now()));
    frames.push({ ms: Date.now() - start, ...await caret() });
  }
  const target = switchToOther ? uuid(i, true) : c.block;
  const at = frames.at(-1);
  // No click, focus call, editor API or synthetic state mutation between Enter and this key.
  await type(marker);
  await wait(170);
  const typed = await caret();
  await ss(name + '-next');
  await release();
  await wait(1150);
  const md = pageFile(title);
  const expected = c.value.slice(0, offset) + marker + c.value.slice(offset);
  const exact = (n) => n.native && n.block === target && (switchToOther || n.selection[0] === offset && n.selection[1] === offset);
  check(name + ' UUID and exact range after async host focus', frames.every(exact), { from: c, frames });
  check(name + ' next key modified only intended body', at.block === typed.block && typed.value?.includes(marker) && md.includes(switchToOther ? typed.value.split('\n')[0] : expected.split('\n')[0]) && md.includes('- 自由随记\n') && md.split(textValue).length === 2 && !md.includes('自由随记' + marker), { marker, typed, md });
}

async function existingParent() {
  const title = titles[2];
  await inputAt(2, 16);
  await press('Control+Period');
  await p.locator('.tc-free-blind input').waitFor();
  await type('备用钥匙两把，请夜班签收。');
  await press('Enter');
  await wait(1200);
  await release();
  await settle(() => pageFile(title).includes('备用钥匙两把'), 'native parent');
  await note(2, { offset: 22, existing: true });
}

async function float() {
  const title = titles[2], md = pageFile(title);
  const ids = body => [...body.matchAll(/^\s*id::\s*(.+)$/gm)].map(m => m[1]);
  const initial = ids(md);
  assert.ok(initial.length >= 4 && initial.every(x => x.length === 36));
  await p.locator('.tc-free-parent .block-content').first().hover();
  await click(p.locator('[data-free-action=float]'), 340);
  const old = p.locator('[aria-label="编辑随记"]');
  const initialFocus = await caret();
  const fields = await old.evaluateAll(list => list.map(el => el.value));
  await ss('floating-open');
  check('Float opens on blank draft; metadata never shown as content', initialFocus.label === '补一条随记' && initialFocus.value === '' && fields.every(v => !v.includes('id::')), { initialFocus, fields });
  // Select first entire editable string, replacing it like a user pasting over a note.
  await old.first().click();
  await press('Meta+a');
  await type('交接：备用钥匙两把，请夜班签收。');
  await wait(850);
  await host('贴回页内', 1400);
  await ss('floating-docked');
  const next = pageFile(title);
  check('Replacing old note leaves native ids in original order', next.includes('交接：备用钥匙两把，请夜班签收。') && JSON.stringify(ids(next)) === JSON.stringify(initial), { initial, after: ids(next), md: next });
}

async function globalStage() {
  await openPanel();
  if (await visible(f, '[data-cadence=morning]'))
    return;
  if (!await text(f, '全局星图').isVisible())
    await click(f.locator('#workbench-navigation .wb-menu > summary'));
  await plugin('全局星图', 500);
  await f.locator('[data-cadence=morning]').first().waitFor();
}
const cadence = id => click(f.locator('[data-cadence="' + id + '"]'), 425);
const fc = (attribute, ms) => click(p.locator('[data-fc-' + attribute + ']'), ms);

async function resizeReader(width) {
  const divider = p.locator('.wb-reading-divider');
  const box = await divider.boundingBox();
  assert.ok(box);
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  const dx = 1400 - width - box.x;
  if (Math.abs(dx) > 0.5) {
    await p.mouse.move(x, y);
    await p.mouse.down();
    await p.mouse.move(x + dx, y, { steps: 11 });
    await p.mouse.up();
    await wait(420);
  }
  const actual = 1400 - (await divider.boundingBox()).x;
  assert.ok(Math.abs(actual - width) < 1.1, 'Reader width ' + actual);
  log('reader-width', actual);
}

async function breath() {
  const trial = titles[2];
  await globalStage();
  await cadence('morning');
  const planned = () => exists(join(root, 'channel/time-stage.json')) ? json('channel/time-stage.json') : {};
  if (!planned().dayItems?.some(d => d.title === trial)) {
    await click(f.locator('[data-open-planning]'));
    const field = f.locator('input[data-plan-draft^="slot:"][data-plan-draft$=":morning"]').first();
    await field.fill(trial);
    await press('Enter');
    await wait(800);
    await cadence('morning');
  }
  if (!await visible(p, '[data-fc-breathe]')) {
    await ss('unbound');
    const morning = await body(f);
    check('Unlinked same-name plan never impersonates project location', /没留|仅记|只有标题|未关联|未留|未记|无原/.test(morning) && !await visible(f, '[data-continue-work]'), morning.slice(0, 550));
    await click(f.locator('[data-start-attention]'), 700);
  }
  await p.locator('[data-fc-breathe]').waitFor();
  const ribbon = await p.locator('.tcs-lsq-focus-bar').innerText();
  check('Quiet Ribbon identifies active work without hover', ribbon.includes(trial), ribbon);
  if (await visible(f, '.tcs-lsq-backdrop')) {
    await press('Escape');
    await wait(540);
  }
  await search(titles[5]);
  await click(f.locator('.wb-write-entry'), 800);
  await settle(async () => (await caret()).block === uuid(5), 'writing body after timer', 2500).catch(async (err) => { check('Timer route preserves editor', false, err.message); await click(editable(uuid(5)), 330); });
  for (const width of [384, 503]) {
    await resizeReader(width);
    if (!(await caret()).native)
      await click(editable(uuid(5)), 400);
    const original = await caret();
    await fc('breathe', 420);
    const hit = await p.locator('.tcs-lsq-focus-slip [data-fc-return]').evaluate(el => {
      const r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
      const slip = el.closest('.tcs-lsq-focus-slip').getBoundingClientRect();
      const cover = document.elementFromPoint(x, y);
      return { x, y, hit: el.contains(cover), top: slip.top, bottom: slip.bottom, right: slip.right, left: slip.left, cover: cover?.tagName, label: el.innerText };
    });
    await ss('breath-' + width);
    await p.mouse.click(hit.x, hit.y);
    await wait(550);
    const closed = !await visible(p, '.tcs-lsq-focus-slip');
    const back = await caret();
    check('Breath slip ' + width + ' center hit actually returns to editor', hit.hit && hit.top >= 0 && hit.left >= 0 && hit.bottom <= 900 && hit.right <= 1400 - width && closed && back.block === original.block && back.selection[0] === original.selection[0], { width, original, hit, closed, back });
    if (!closed) {
      if (before) {
        await closePanel();
        await fc('return');
        await search(titles[5]);
      }
      else
        throw Error('Occluded pause slip');
    }
  }
  await closePanel();
  if (!(await caret()).native)
    await click(editable(uuid(5)), 280);
  const draft = '那卷河堤照片要补两张。';
  await fc('pause');
  await p.locator('[data-fc-stop-input]').fill(draft);
  await fc('return');
  await release();
  await jump(titles[2]);
  await click(editable(uuid(2, true)), 350);
  await fc('pause');
  const input = p.locator('[data-fc-stop-input]');
  const value = await input.inputValue();
  const slip = await p.locator('.tcs-lsq-focus-slip').innerText();
  await ss('earlier-draft');
  check('Earlier draft does not masquerade as current page', !value.includes(draft) && slip.includes(titles[5]) && /沿用|使用/.test(slip), { value, slip });
  const stopped = '先对照旧路两轮靠泊记录，再约夜班复查。';
  await input.fill(stopped);
  await fc('save-stop', 1250);
  await settle(() => pageFile(titles[2]).includes(stopped), 'pause line written');
  const stopPage = pageFile(titles[2]);
  check('Native stop anchored to selected block and unique', stopPage.includes('tc-stop-anchor:: ' + uuid(2, true)) && stopPage.split(stopped).length === 2, stopPage);
  await jump(titles[0]);
  await fc('resume', 2300);
  const restored = await caret();
  const hostState = await body(p);
  await ss('pause-resume');
  check('Cross-page timer returns to verified recorded block', restored.native && restored.block === uuid(2, true), { restored, hostState: hostState.slice(-360) });
  if (await visible(p, '[data-fc-pause]')) {
    await fc('pause');
    await fc('leave', 550);
  }
  if (!await visible(p, '[data-fc-finish]') && await visible(p, '.tcs-lsq-focus-bar summary'))
    await click(p.locator('.tcs-lsq-focus-bar summary'));
  if (await visible(p, '[data-fc-finish]'))
    await fc('finish', 750);
}

async function jump(title) {
  await press('Escape');
  await press('Meta+k');
  await wait(300);
  await type(title);
  await wait(720);
  await press('Enter');
  await wait(950);
  await settle(() => p.locator('.page-title').filter({ hasText: title }).first().isVisible(), 'native navigation: ' + title);
}

async function stage(route, data = {}) {
  verifyGraph();
  const desc = json('channel/workspace-plugin.json');
  assert.match(desc.baseUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.ok(['/stage/state', '/stage/capture'].includes(route));
  const response = await fetch(desc.baseUrl + route, {
    headers: { 'content-type': 'application/json', 'x-workspace-instance': desc.instanceId, authorization: 'Bearer ' + desc.token },
    body: JSON.stringify(data), method: 'POST', redirect: 'error'
  });
  assert.ok(response.ok, 'isolated companion ' + route + ' ' + response.status);
  log(route, data);
  return (await response.json()).value;
}
const records = () => json('channel/stage-inbox-state.json');
const timeState = () => json('channel/time-stage.json');
const reviews = () => readdirSync(join(root, 'work')).filter(s => /^复盘___\d{4}-W\d+\.md$/.test(s));
const reviewFile = () => reviews().map(name => file('work/' + name)).join('\n');

async function ledger() {
  const commitment = '给厂方回电话', idea = '借一面镜子看桥洞';
  const seed = async (name, pocketHint) => {
    if (!(await stage('/stage/state')).inbox.some(item => item.text.includes(name)) && !recordsSafe().some(e => e.text.includes(name)))
      await stage('/stage/capture', { text: name, pocketHint, sourceAgent: '栈桥演练', waitOnlineMs: 0 });
  };
  const recordsSafe = () => exists(join(root, 'channel/stage-inbox-state.json')) ? records().flowLedger : [];
  await seed(commitment, 'commit');
  await seed(idea, 'spark');
  await wait(1600);
  await globalStage();
  await cadence('morning');
  const tab = key => click(f.locator('[data-inbox-tab=' + key + ']:visible'), 500);
  if (!await visible(f, '[data-inbox-tab=ledger]'))
    await click(f.locator('[data-tcs-toggle-inbox]'), 460);
  const one = async (key, term, nth) => {
    const count = async () => {
      const s = await stage('/stage/state');
      const source = s.inbox.filter(i => i.text.includes(term));
      const moves = timeState().weekMoves.filter(r => r.title.includes(term));
      const weekly = reviewFile();
      const history = recordsSafe().filter(e => e.text.includes(term));
      return {
        source: source.length, sourceIds: source.map(i => i.id), destination: key === 'commit' ? moves.length : weekly.split(term).length - 1,
        moves: moves.map(e => [e.id, e.title, e.state, e.weekKey]), weekly: key === 'spark' ? weekly : undefined,
        receipts: history.map(e => [e.id, e.inboxId, e.destination, e.targetId, e.undone || false])
      };
    };
    const put = async () => {
      await tab(key);
      const row = f.locator('[data-inbox-id]:visible').filter({ hasText: term }).first();
      const add = row.locator(key === 'commit' ? '[data-inbox-to-week]' : '[data-archive-review]');
      await click(add, 820);
    };
    const undo = async () => {
      await tab('ledger');
      const row = f.locator('.tcs-ledger-row:visible').filter({ hasText: term }).filter({ has: f.locator('[data-undo-ledger]') }).first();
      await click(row.locator('[data-undo-ledger]'), 750);
    };
    const trace = [];
    const readback = async (label) => {
      const entry = await count();
      trace.push(entry);
      log(key + '-' + label, entry);
      await ss(key + '-' + label);
    };
    await put();
    await readback('placed');
    await undo();
    await readback('undo');
    check(nth + ' unedited undo needs no conflict decision', trace.at(-1).source === 1 && !await visible(f, '[data-ledger-keep]'), trace.at(-1));
    await put();
    await readback('again');
    check(nth + ' destination 1→0→1, original 0→1→0', trace.every((s, i) => s.destination === (i === 1 ? 0 : 1) && s.source === (i === 1 ? 1 : 0)), trace.slice());
    if (key === 'spark' && !before) {
      const names = reviews();
      assert.equal(names.length, 1);
      const path = 'work/' + names[0];
      const original = file(path);
      const edited = original.replace(term, term + '，我想先试一面旧镜子');
      assert.notEqual(edited, original);
      // This is an independent simulated user edit, not a mutation of Companion memory.
      write(join(root, path), edited);
      await undo();
      await readback('changed');
      const conflict = await body(f);
      const keep = f.locator('[data-ledger-keep]');
      check('Edited weekly note prompts without silently moving source', await keep.first().isVisible() && file(path) === edited && trace.at(-1).source === 0, conflict.slice(-430));
      await click(f.locator('[data-ledger-cancel]'), 500);
      check('Cancel preserves edited review and archived source', file(path) === edited && (await count()).source === 0 && !await visible(f, '[data-ledger-keep]'));
      await undo();
      await click(keep, 800);
      await readback('kept');
      const kept = trace.at(-1);
      check('Explicit card-only restore preserves edited file byte-for-byte', kept.source === 1 && file(path) === edited, kept);
      await tab('spark');
      const row = f.locator('[data-inbox-id]:visible').filter({ hasText: term }).first();
      const button = row.locator('[data-archive-review]');
      if (await button.isVisible() && await button.isEnabled())
        await click(button, 620);
      await readback('prevent-duplicate');
      check('Edited review cannot be silently duplicated on a second placement', file(path) === edited, { ...trace.at(-1), ui: (await body(f)).slice(-490) });
    }
  };
  await one('commit', commitment, 'Week JSON');
  await one('spark', idea, 'Review Markdown');
  if (await visible(f, '[data-inbox-tab=ledger]'))
    await click(f.locator('[data-tcs-toggle-inbox]'));
}

async function journal() {
  if (await visible(f, '#tcs-reflection-editor'))
    await plugin('合上', 600);
  await globalStage();
  if (await visible(f, '[data-inbox-tab=ledger]'))
    await click(f.locator('[data-tcs-toggle-inbox]'));
  await cadence('morning');
  const link = f.locator('[data-journal]:visible').first();
  const journalFile = () => file('graph/journals/' + owned.date + '.md');
  const beforeVisit = journalFile();
  await click(link, 0);
  const timeline = [], start = Date.now();
  for (const ms of [0, 50, 100, 150, 200, 250, 350, 500, 800, 1200, 1650, 2500, 3000]) {
    await wait(Math.max(0, start + ms - Date.now()));
    timeline.push({ ms: Date.now() - start, ...await p.evaluate(() => {
        const el = document.activeElement;
        const wrap = document.querySelector('#main-content-container .add-button-link-wrap[tabindex="0"]');
        const current = el.contentDocument?.activeElement;
        const message = [...document.querySelectorAll('body *')].find(n => n.getBoundingClientRect().width > 0 && n.innerText?.trim() === '按 Enter 在今日日记另起一行');
        return { tag: el.tagName, id: el.id, inFrame: current ? [current.tagName, current.id, current.className] : null, wrap: !!wrap, focused: wrap === el, toast: message?.getBoundingClientRect()?.width, route: decodeURIComponent(document.location.hash) };
      }) });
    if (ms === 1200)
      await ss('journal-offer');
  }
  log('journal-timeline', timeline);
  const where = await caret();
  const journal = await p.evaluate(() => {
    const main = document.querySelector('#main-content-container');
    const slots = [...main.querySelectorAll('.add-button-link-wrap[tabindex="0"],.ls-block:not([blockid]) > .flex-row > .flex-1[tabindex="0"]')].filter(n => n.getClientRects().length && !n.closest('[hidden],[aria-hidden="true"],#right-sidebar,.references-blocks,.block-ref'));
    return { expected: main.innerText.includes('早班交接'), route: decodeURIComponent(document.location.hash), title: main.querySelector('.page-title,.journal-title')?.innerText, add: slots.length, focused: slots.length === 1 && slots[0] === document.activeElement, focus: document.activeElement.className, visible: [...main.querySelectorAll('.add-button-link-wrap')].map(n => [n.className, n.tabIndex, !!n.getClientRects().length]) };
  });
  log('native-journal-probe', journal);
  check('只写日记 stays read-only before Enter', journalFile() === beforeVisit && journal.expected, { journal, where, beforeVisit, afterVisit: journalFile() });
  check('Journal with no empty block offers one deliberate start', journal.focused && journal.add === 1 && !where.native, { journal, where });
  await ss('journal-focus');
  if (!before && journal.focused) {
    await press('Enter');
    await wait(620);
    const now = await caret();
    check('Enter opens a fresh native block instead of editing a managed row', now.native && !!now.block && !now.value, now);
    if (now.native && !now.value) {
      const own = '交班前，再拍一次灯罩。';
      await type(own);
      await wait(300);
      await ss('journal-start');
      await release();
      await wait(800);
      check('Journal manual first line really persists', journalFile().startsWith(beforeVisit.trimEnd()) && journalFile().split(own).length === 2, journalFile());
    }
  }
  await release();
  await globalStage();
  await cadence('morning');
  await cadence('reflect');
  const editor = f.locator('#tcs-reflection-editor');
  const focused = await editor.evaluate(e => document.activeElement === e);
  check('晚间手记 receives focus without extra click', focused);
  if (!focused)
    await click(editor);
  const sentence = '潮水退了，今晚先收起桥边的尺子。';
  const prior = journalFile();
  assert.equal(await editor.inputValue(), '');
  await type(sentence);
  await wait(420);
  check('Typing immediately lands in the evening draft', await editor.inputValue() === sentence, await editor.inputValue());
  await plugin('合上', 600);
  await globalStage();
  await cadence('reflect');
  const back = await editor.evaluate(e => ({ focused: document.activeElement === e, text: e.value, at: e.selectionStart, end: e.selectionEnd }));
  check('Evening draft returns at its last character', back.focused && back.text === sentence && back.at === sentence.length && back.end === sentence.length, back);
  await click(f.locator('[data-rf-reveal]'));
  await click(f.locator('[data-rf-ask]'));
  await ss('journal-question');
  const question = await f.locator('[data-rf-question]').innerText();
  await click(f.locator('.tcs-rf-save-btn'), 1500);
  await settle(() => journalFile().includes(sentence), 'Journal write');
  const next = journalFile();
  const appended = next.slice(prior.trimEnd().length).trim();
  const bodyOnly = appended.replace(/\n\s*id:: [\da-f-]+$/i, '').trim();
  check('Native Journal adds only literal handwriting', next.startsWith(prior.trimEnd()) && bodyOnly === '- ' + sentence && question.length > 0, { question, bodyOnly, appended });
  await ss('journal-saved');
  await plugin('合上', 600);
}

async function offline() {
  await globalStage();
  await cadence('shutdown');
  const field = f.locator('[data-shutdown-form] [name=title]');
  const submit = f.locator('[data-shutdown-form] button[type=submit]');
  const line = '核对十七号的潮位标尺，给东桥回电话。';
  const count = () => timeState().dayItems.filter(item => item.title === line).length;
  assert.equal(count(), 0);
  await field.fill(line);
  await ss('offline-type');
  await control('offline');
  await click(submit, 1050);
  await ss('offline-failed');
  const notice = await body(f);
  check('Offline cannot claim success or swallow draft', count() === 0 && await field.inputValue() === line && /断开|未连接|未保存|无法连接|未能保存/.test(notice), { count: count(), draft: await field.inputValue(), text: notice.slice(-480) });
  await control('online');
  await wait(520);
  const retry = f.locator('[data-retry-connection]');
  if (await retry.isVisible())
    await click(retry);
  await settle(async () => !await retry.isVisible(), 'reconnect', 22000);
  const refreshed = await f.locator('.tcs-root').innerText();
  check('Reconnect never silently writes and removes offline message', count() === 0 && await field.inputValue() === line && !/未连接，暂时|没能保存|未保存|断开连接|伴随服务未连接/.test(refreshed), { count: count(), draft: await field.inputValue(), text: refreshed.slice(-480) });
  await ss('offline-restored');
  await click(submit, 900);
  await settle(() => count() === 1, 'explicit retry');
  await ss('offline-saved');
  check('Explicit retry is written exactly once', count() === 1, timeState().dayItems.filter(x => x.title === line).map(x => [x.date, x.slotId, x.title]));
}

async function linkedAddress() {
  const i = 5;
  const title = titles[i];
  const second = uuid(i, true);
  const choose = async (label) => {
    await globalStage();
    await cadence('morning');
    for (let turn = 0; turn < 22; turn++) {
      const choice = f.locator('[data-morning-choice]');
      const copy = await choice.innerText();
      if ((await choice.locator('h2').innerText()).trim() === title && await visible(f, '[data-continue-work]')) {
        check('Morning names the next action: ' + label, copy.includes(label), copy);
        return;
      }
      if (!await visible(f, '[data-choice-next]'))
        break;
      await click(f.locator('[data-choice-next]'), 250);
    }
    throw Error('No real project choice for ' + title);
  };
  const finishFocus = async () => {
    if (!await visible(p, '[data-fc-finish]'))
      await click(p.locator('.tcs-lsq-focus-bar summary'));
    await fc('finish', 970);
    assert.equal(timeState().activeFocus, null);
  };
  const pageTarget = () => p.locator('.page-title').filter({ hasText: title }).first().isVisible();
  await choose('打开项目页');
  await ss('link-page');
  assert.equal(timeState().activeFocus, null);
  await click(f.locator('[data-continue-work]'), 1400);
  check('Page-only opens the correct project without starting a timer', await pageTarget() && !timeState().activeFocus, { title, active: await caret(), route: await p.evaluate(() => decodeURIComponent(document.location.hash)) });
  await ss('link-page-opened');
  await choose('打开项目页');
  await click(f.locator('[data-start-attention]'), 1600);
  await settle(async () => await visible(p, '[data-fc-breathe]') && await pageTarget(), 'linked focus');
  const active = timeState().activeFocus;
  const ref = json('channel/work-catalog.json').graphs[0].works.find(row => row.title === title).workRef;
  check('Timed page action carries the real project UUID', active?.workRef?.rootUuid === ref.rootUuid, { title, expected: ref.rootUuid, observed: active?.workRef?.rootUuid });
  const stopLine = async (sentence) => {
    if ((await caret()).block !== second)
      await click(editable(second), 420);
    await fc('pause');
    await p.locator('[data-fc-stop-input]').fill(sentence);
    await fc('save-stop', 1250);
    await settle(() => pageFile(title).includes(sentence), 'committed stop');
  };
  const first = '先向店里确认是第几卷。', next = '只冲洗河堤那一卷。';
  await stopLine(first);
  await ss('link-stopped');
  const stopId = sentence => p.evaluate(note => {
    const rows = [...document.querySelectorAll('#main-content-container .ls-block[blockid]')].filter(n => n.innerText?.includes(note));
    return rows.map(n => n.getAttribute('blockid'));
  }, sentence);
  const initial = pageFile(title), initialIds = await stopId(first);
  await jump(titles[1]);
  await fc('resume', 2300);
  const resumed = await caret();
  check('A linked timer can resume to second paragraph across pages', resumed.native && resumed.block === second, resumed);
  await stopLine(next);
  const updated = pageFile(title);
  const nextIds = await stopId(next);
  check('Second pause updates one controlled block in place', updated.split('tc-stop-anchor::').length === 2 && updated.includes('tc-stop-anchor:: ' + second) && !updated.includes(first) && updated.split(next).length === 2 && initialIds.length === 1 && nextIds.length === 1 && initialIds[0] === nextIds[0], { initial, updated, initialIds, nextIds });
  await finishFocus();
  await jump(titles[0]);
  await choose('回原段');
  await ss('link-block');
  await click(f.locator('[data-continue-work]'), 2000);
  const end = await caret();
  check('Morning returns to actual stopped paragraph without timing', end.native && end.block === second && !timeState().activeFocus, end);
  await ss('link-block-opened');
}

async function run() {
  await connect();
  const only = process.argv.find(x => x.startsWith('--only='))?.slice(7).split(',');
  const test = (name) => !only || only.includes(name);
  if ((await caret()).native)
    await release();
  if (await visible(f, '.tcs-lsq-backdrop') && await isOpen()) {
    await press('Escape');
    await wait(450);
  }
  if (test('first')) {
    if (!await visible(p, '.journal-title') && await visible(p, '[title=Home]'))
      await click(p.locator('[title=Home]'), 650);
    await note(0, { offset: 19 });
    await note(1, { offset: 4 });
  }
  if (test('existing'))
    await existingParent();
  if (test('float'))
    await float();
  if (test('draft'))
    await note(3, { offset: 10, restoreDraft: true });
  if (test('switch'))
    await note(4, { offset: 7, switchToOther: true });
  if (test('breath'))
    await breath();
  if (test('ledger'))
    await ledger();
  if (test('journal'))
    await journal();
  if (test('offline'))
    await offline();
  if (!before && test('linked'))
    await linkedAddress();
}
try {
  await run();
}
catch (error) {
  check('Complete native route', false, error.message.slice(0, 400));
  if (p)
    await ss('diagnostic').catch(() => { });
  if (f)
    console.error('Panel:', (await body(f).catch(() => '')).slice(-830));
  if (p)
    console.error('Host:', (await body(p).catch(() => '')).slice(-580), await caret().catch(() => null));
  throw error;
}
finally {
  if (browser)
    await browser.close();
  finish({ logseq: owned?.logseqVersion, pluginSHA256: owned?.pluginSHA256 });
}
