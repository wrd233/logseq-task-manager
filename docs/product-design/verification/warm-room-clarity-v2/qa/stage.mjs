/* global document, innerWidth, innerHeight, getComputedStyle */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import console from 'node:console';
import process from 'node:process';
import { before, check, chromium, click, finish, log, shot, wait } from './evidence.mjs';
const repo = process.cwd();
const { build } = createRequire(join(repo, 'package.json'))('esbuild');
const { StageEngine, TimeEngine, dateKeyFromMs, weekKeyFor } = await import(pathToFileURL(join(repo, 'packages/stage-runtime/src/index.ts')));
const bundle = await build({ stdin: { contents: 'import {mountSharedStageView} from "./packages/stage-runtime/src/index.ts";' +
      'const api=mountSharedStageView(document.querySelector("main"),{source:"logseq",showCloseButton:true,showStandaloneButton:true,' +
      'dispatch:a=>window.dispatchFixture(a),onOpenTargetInLogseq:t=>window.opened("locate",t),' +
      'onOpenWork:t=>window.opened("work",t),onOpenInDsh:t=>window.opened("dsh",t),' +
      'onOpenJournal:()=>true,onFocusStarted:()=>{},onDiscussInDsh:()=>{throw Error("unexpected external discussion");}});' +
      'api.update(window.initialFixture);', resolveDir: repo }, platform: 'browser', bundle: true, write: false, minify: true, format: 'iife', target: 'chrome110' });
const browser = await chromium.launch({ executablePath: process.env.QA_CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true,
  args: ['--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run'] });
const day = 86400000;
const baseTime = new Date(2026, 11, 16, 8, 15).valueOf();
const day0 = '2026-12-16', day1 = '2026-12-17';
assert.equal(dateKeyFromMs(baseTime), day0);
const stop = '先核旧线，再拆保护盖。东侧还在等验收照片。';
const lastBlock = '655a1001-1682-4a02-aa01-024303a96102';
const old = ['带回巡检表', '复印交接卡', '看潮位灯图', '找旧开关', '去西桥', '校表', '约安检'];
const tomorrow = ['校准雾灯', '对发货单', '给东桥回电'], replacement = '核对航标';
const projectName = '栈桥切换方案', secondProject = '潮位灯巡检';
const ideas = ['请水手在进港前校准潮位', '北墙遇雨渗水', '检查接头护套', '一号灯测试一次', '备份录像', '查旧闸检修记录', '清点仓库', '给人行道加灯', '画应急电路图', '安排夜班测距', '换掉黑白标签', '墙上贴网格图', '校对门号', '交接校时单', '对比上周潮位', '拍照记录桥面', '找出旧号码表', '复核入场人员', '约东桥复查'];

function calendar() {
  return [[16, 9, 10], [17, 9, 11], [17, 11, 12], [21, 9, 10], [22, 9, 13], [24, 13, 18], [25, 9, 18]].map(([d, h1, h2], i) => {
    const date = '2026-12-' + d, startTime = String(h1).padStart(2, '0') + ':00', endTime = h2 + ':00';
    return { id: 'event' + i, title: ['交班', '潮汐演练', '值守交接', '图纸复核', '码头勘测', '年度复盘', '联调'][i], calendarName: '合成测试', date, startTime, endTime, startAt: date + 'T' + startTime, endAt: date + 'T' + endTime, durationMinutes: (h2 - h1) * 60, slotId: h1 >= 12 ? 'afternoon' : 'morning' };
  });
}

function setupFixture(kind) {
  const gap = ['unlinked', 'linked', 'distinct', 'quiet', 'page'].includes(kind), huge = kind === 'unlinked';
  const graphId = 'graph:/synthetic-harbour';
  const names = [projectName, secondProject, '雨棚图纸', '试航手册', '跨年照片', '山房书架', '岛上读书会', '清点冬衣'];
  if (huge)
    for (let i = 8; i < 155; i++)
      names.push(ideas[i % ideas.length] + ' · 第' + (Math.floor(i / ideas.length) + 1) + '次');
  const ref = (i, sourceKind = 'page') => ({ kind: 'logseq', graphId, rootUuid: '65000001-4231-4000-b091-' + String(i + 1).padStart(12, '0'), sourceKind });
  const works = names.map((title, i) => ({ workRef: ref(i), title, objectType: 'Project', location: '港湾 / ' + title, parentAreas: [i < 4 ? '港口运维' : '家与生活'], lifecycleState: 'active', updatedAt: baseTime - (kind === 'quiet' ? 21 : i === 0 ? 7 : i % 4 + 1) * day }));
  const catalog = [{ schemaVersion: 1, graphId, graphName: '港湾', refreshedAt: baseTime, works }];
  const keys = works.map(w => JSON.stringify(w.workRef));
  if (kind === 'scope')
    works.push(...ideas.map((title, i) => ({ title, workRef: ref(i + 500, 'block'), objectType: '事务', location: '港湾 / ' + projectName + ' / 交接', parentAreas: ['港口运维'], lifecycleState: 'active', updatedAt: baseTime - 7 * day - i * 60000 })));
  const stage = new StageEngine();
  const areas = [
    { name: '港口运维', focusRole: huge ? 'side' : 'main', workKeys: keys.slice(0, 4), quarterGoal: '交接班时能从容撤掉旧线。', antiGoal: '不同时动两侧栈桥', weeklyMinimum: '每周跟一班夜潮' },
    { name: '家与生活', focusRole: 'side', workKeys: keys.slice(4, huge ? 15 : undefined), quarterGoal: '留好每个月的一张合影。', weeklyMinimum: '给父亲打一次电话' }
  ];
  if (huge) {
    const others = ['内河值班', '港区改造', '备件库存', '图纸归档', '班组培训', '临时工单', '海图更新', '家人合影', '相机保养', '社团阅读', '郊外步道', '夜航记录', '返修备件', '雨夜巡检'];
    areas.push(...others.map((name, i) => ({ name, focusRole: i < 2 ? 'side' : i < 5 ? 'maintenance' : 'parked', workKeys: keys.slice(15 + i * 10, 25 + i * 10) })));
  }
  const proposal = stage.proposeAreas({ agent: 'test', areas, catalog });
  stage.resolveProposals([{ proposalId: proposal.id, action: 'accept' }], baseTime - 8 * day);
  const areaId = stage.getRegistry().areas.find(a => a.name === '港口运维').id;
  const project = { areaId, projectWorkKey: keys[0], workRef: ref(0) };
  let time = new TimeEngine(undefined, baseTime - 8 * day), now = baseTime;
  if (kind !== 'quiet') {
    const unbound = huge ? {} : project;
    // Identical project and title are not proof of a shared stopping point.
    // Only "linked" actually records focus against today's dated row.
    const rowId = kind === 'linked'
      ? time.placeDayItem({ ...project, title: projectName, slotId: 'morning', date: day0 }, baseTime - 8 * day).item.id
      : undefined;
    time.startFocus({ ...unbound, ...(rowId ? { dayItemId: rowId } : {}), title: huge ? '手填：核对上周照片' : projectName, slotId: 'morning' }, baseTime - 7 * day - 25 * 60000);
    time.finishFocus({ stopNote: huge ? '只留下过一句，不曾关联项目。' : stop, ...(huge || kind === 'page' ? {} : { lastBlockUuid: lastBlock }) }, baseTime - 7 * day);
    if (gap)
      old.forEach((title, i) => time.placeDayItem({ title, slotId: ['morning', 'afternoon', 'evening'][i % 3], date: dateKeyFromMs(baseTime - (3 + i % 4) * day), overflowMode: 'stack' }, baseTime - 3 * day));
    const dayItem = kind === 'unlinked' ? {} : project;
    if (kind !== 'dusk' && !rowId)
      time.placeDayItem({ ...dayItem, title: projectName, slotId: 'morning', date: day0 }, baseTime - (gap ? 3 : 0) * day);
    if (kind === 'dusk') {
      now += 10 * 3600 * 1000;
      tomorrow.forEach(title => time.placeDayItem({ title, date: day1, slotId: 'morning', overflowMode: 'stack' }, baseTime));
    }
    if (kind === 'plan') {
      const move = time.addWeekMove({ title: '先校准两台表', weekKey: weekKeyFor(day0) }, baseTime);
      time.placeDayItem({ title: move.title, date: day1, slotId: 'afternoon', weekMoveId: move.id }, baseTime);
    }
    if (kind === 'rhythm')
      time.placeDayItem({ title: '写完交接单', slotId: 'afternoon', date: day0 }, baseTime);
  }
  const count = kind === 'quiet' ? 0 : gap ? 50 : kind === 'plan' ? 32 : 2;
  const inbox = Array.from({ length: count }, (_, i) => {
    const promise = kind !== 'plan' && (i === 1 || i === count - 3);
    const voice = kind === 'plan' && i === 4;
    return { id: 'received-' + i, status: 'new', createdAt: baseTime - (i + 1) * 60000, updatedAt: baseTime - (i + 1) * 60000,
      sourceLabel: voice ? '随口记' : '日记', sourceType: voice ? 'ios-shortcut' : 'journal',
      text: voice ? '随口记：记得取回东桥钥匙' : promise ? (i === 1 ? '明年 1 月 3 日答应叶班长交复核图' : '答应阿舟明天回电，确认最后一班潮') : '交班 ' + (i + 1) + ' · ' + ideas[i % ideas.length], pocketHint: promise ? 'commit' : 'sweep' };
  });
  const actions = [], events = calendar(), opens = [];
  const make = () => {
    const clock = time.buildSnapshot(now, events, { status: 'ok', throughDate: '2026-12-27', eventCount: events.length, footprintCalendarEnabled: false, footprintCalendarName: '测试', checkedAt: now });
    return stage.buildSnapshot(catalog, inbox, now, undefined, undefined, clock);
  };
  const dispatch = action => {
    actions.push(action);
    log('dispatch', action);
    if (action.type === 'time')
      time.applyAction(action.action, now);
    else
      stage.applyUserAction(action, { catalog, inbox, now });
    return make();
  };
  function reloadMorning() { time = new TimeEngine(time.getRegistry()); now = baseTime + day; }
  return { kind, make, dispatch, actions, opens, areaId, project, reloadMorning };
}
let page, fixture;
const errors = [];
const see = async (selector) => page.locator(selector).first().isVisible();
const find = sel => page.locator(sel).first();
const pick = (sel, d = 340) => click(find(sel), d);
const read = sel => find(sel).innerText();
const cadence = kind => pick('[data-cadence=' + kind + ']');

async function setup(kind, width = 1160, height = 740, existing) {
  if (page)
    await page.close();
  fixture = existing ?? setupFixture(kind);
  page = await browser.newPage({ viewport: { width, height }, colorScheme: 'dark', timezoneId: 'Asia/Shanghai', locale: 'zh-CN', reducedMotion: 'reduce' });
  page.setDefaultTimeout(3200);
  page.on('pageerror', error => { errors.push(error.message); log('pageerror', error.message); });
  await page.route('**/*', route => route.abort());
  await page.setContent('<!DOCTYPE html><html lang="zh-CN" data-wb-theme="dark"><meta charset="utf-8"><style>html,body,main{margin:0;width:100%;height:100%}</style><body><main></main></body></html>');
  await page.exposeFunction('dispatchFixture', a => fixture.dispatch(a));
  await page.exposeFunction('opened', (type, target) => { fixture.opens.push({ type, target }); log('target', { type, target }); });
  await page.evaluate(s => { document.defaultView.initialFixture = s; }, fixture.make());
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await wait(430);
  const state = fixture.make();
  log('fixture', { kind, projects: state.areas.map(a => [a.name, a.projects.length]), dormant: state.dormantAreas.length, inbox: state.inbox.length, gap: state.time.workbenchGapDays, week: state.time.weekKey, carry: state.time.carryoverItems.length });
}

async function capture(name) {
  const snap = await page.evaluate(() => {
    const holder = document.querySelector('.tcs-root');
    const buttons = [...holder.querySelectorAll('button,summary,textarea,input,select')].filter(n => {
      const r = n.getBoundingClientRect();
      return r.width && r.height && getComputedStyle(n).visibility !== 'hidden' && n.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    });
    return { width: innerWidth, height: innerHeight, overflow: document.documentElement.scrollWidth - innerWidth, text: holder.innerText.slice(0, 2000), controls: buttons.map(el => el.textContent.trim().slice(0, 40) || el.getAttribute('aria-label')) };
  });
  log('projection', { name, ...snap });
  await shot(page, name);
  assert.ok(snap.overflow <= 1, 'Horizontal overflow ' + name);
  return snap.text;
}
const planning = async () => {
  if (await see('[data-open-planning]'))
    await pick('[data-open-planning]');
};

async function routes() {
  for (const kind of ['unlinked', 'page', 'linked', 'distinct', 'quiet']) {
    await setup(kind);
    const state = fixture.make();
    if (kind === 'quiet') {
      check('No changed facts never blocks entry', !await see('.tcs-restart-card') && !await see('[data-open-changes]'), state.restartDeck);
      continue;
    }
    await cadence('morning');
    await capture('morning-' + kind);
    const focus = await read('[data-morning-choice]');
    const expected = { unlinked: '没留位置', page: '打开项目页', distinct: '打开项目页', linked: '回原段' }[kind];
    check('Morning certainty ' + kind, focus.includes(expected), focus);
    if (kind !== 'unlinked') {
      if (await see('[data-continue-work]'))
        await pick('[data-continue-work]');
      check('Morning ' + kind + ' opens only verified source without starting a timer', fixture.opens.at(-1)?.target.workRef.rootUuid === fixture.project.workRef.rootUuid &&
        (fixture.opens.at(-1)?.target.lastBlockUuid ?? null) === (kind === 'linked' ? lastBlock : null) &&
        !fixture.make().time.activeFocus, fixture.opens);
    }
    if (kind === 'distinct') {
      check('Separate entry cannot borrow old stop text from same project', !focus.includes(stop) && !focus.includes('回原段'), focus);
      continue;
    }
    if (!await see('[data-open-changes]'))
      await planning();
    await pick('[data-open-changes]');
    await capture('return-' + kind);
    const copy = await read('.tcs-restart-card');
    if (kind === 'unlinked') {
      check('155 projects, no main: no guessed resume target', !state.areas.some(a => a.focusRole === 'main') && !await see('[data-restart-open-source]') && copy.includes('没留位置') && !copy.includes('当前主线'), { copy, areas: state.areas.length });
      check('One return sheet prioritises dated commitments', !await see('[data-restart-next]') && await page.locator('[data-restart-promise]').count() === 2 && /记录/.test(copy) && /约定/.test(copy) && /2027|1 月 3 日/.test(copy), copy);
      if (before) {
        for (let i = 2; i <= 3 && await see('[data-restart-next]'); i++) {
          await pick('[data-restart-next]');
          await capture('return-unlinked-' + i);
        }
      }
      else {
        const due = find('.tcs-return-later summary');
        const remains = await due.innerText();
        check('Only the near promise needs attention', copy.includes('答应阿舟明天回电') && !copy.includes('叶班长') && /2027\s*年\s*1\s*月\s*3\s*日/.test(remains), { copy, remains });
        await click(due);
        const later = await read('.tcs-return-later [data-restart-promise]');
        check('Later work retains a cross-year date and the source date', later.includes('叶班长') && /2027\s*年\s*1\s*月\s*3\s*日/.test(later) && /12\s*月\s*16\s*日.*记录/.test(later), later);
        await capture('return-later');
        await click(due);
        await pick('[data-restart-details] summary');
        const changes = await page.locator('[data-restart-change]').count();
        const records = await page.locator('[data-restart-notes] p').count();
        check('Separate lists preserve project targets under a busy inbox', changes === 77 && records === 48, { changes, records });
        await capture('updates');
        await pick('[data-restart-details] summary');
        await pick('[data-restart-notes] summary');
        await capture('return-notes');
        await pick('[data-restart-notes] summary');
        await pick('.tcs-return-placement summary');
        const carry = await read('.tcs-return-placement');
        check('Bulk move previews count and exact original items', old.every(x => carry.includes(x)) && carry.includes('7') && carry.includes('本周'), carry);
        await capture('carry-preview');
        await pick('[data-restart-settle-carryover]');
        const moved = fixture.make().time;
        await capture('carry-applied');
        check('Move submitted as displayed, undo stays in place', moved.carryoverItems.length === 0 && old.every(title => moved.weekMoves.some(x => x.title === title)) && await see('[data-scope-undo]'), { carry: moved.carryoverItems.length, week: moved.weekMoves.map(x => x.title) });
        await pick('[data-scope-undo]');
        const restored = fixture.make().time;
        check('Undo restores original dated items exactly', restored.weekMoves.length === state.time.weekMoves.length && JSON.stringify(restored.carryoverItems) === JSON.stringify(state.time.carryoverItems), restored.carryoverItems.map(x => x.title));
      }
    }
    else {
      check('Return sheet ' + kind + ' destination label', copy.includes(expected), copy);
      if (!before) {
        await pick('[data-restart-open-source]');
        const dest = fixture.opens.at(-1)?.target;
        check('Return sheet ' + kind + ' matches linked page/block', dest?.workRef.rootUuid === fixture.project.workRef.rootUuid && (dest?.lastBlockUuid ?? null) === (kind === 'linked' ? lastBlock : null), dest);
      }
    }
  }
}

async function scope() {
  await setup('scope', 1280, 800);
  await planning();
  await pick('[data-tcs-tab=season]:visible');
  const a = fixture.areaId;
  const area = () => fixture.make().areas.find(row => row.id === a);
  assert.equal(area().projects.length, 4);
  await capture('areas');
  await pick('[data-area-open="' + a + '"]');
  await capture('area-detail');
  const proj = page.locator('[data-project-open]').filter({ hasText: projectName }).first();
  await click(proj, 420);
  await page.mouse.move(22, 32);
  await wait(150);
  await capture('children');
  const labels = await page.evaluate(() => {
    const elements = sel => [...document.querySelectorAll(sel)];
    const shown = n => {
      const rect = n.getBoundingClientRect(), style = getComputedStyle(n);
      return !n.closest('details:not([open])') && rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && Number(style.opacity) > 0 && n.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    };
    return { more: document.querySelector('.tcs-child-more summary')?.innerText, ls: elements('[data-open-logseq-child]').filter(shown).length, dsh: elements('[data-open-dsh-child]').filter(shown).length, total: elements('[data-open-logseq-child]').length };
  });
  check('Nineteen rows do not generate a 38-button wall', labels.total === 19 && labels.ls === 6 && labels.more === '其余 13 项' && labels.dsh === 0, labels);
  if (!before) {
    await pick('.tcs-child-more summary');
    const target = page.locator('[data-open-logseq-child]').nth(8);
    await target.hover();
    await wait(210);
    const id = JSON.parse(await target.getAttribute('data-open-logseq-child'))[1];
    const echo = page.locator('[data-open-dsh-child]').nth(8);
    const shown = await echo.evaluate(n => getComputedStyle(n).visibility !== 'hidden' && Number(getComputedStyle(n).opacity) > 0);
    await capture('children-more');
    await click(target);
    const latest = fixture.opens.at(-1);
    check('Hover reveals collaboration, title opens the selected block', shown && latest?.target.workRef.rootUuid === JSON.parse(id).rootUuid && latest.type === 'locate', latest);
  }
  await pick('[data-l2-restart]');
  if (before)
    for (let i = 0; i < 3 && await see('[data-restart-next]'); i++)
      await pick('[data-restart-next]');
  await capture('single');
  const sheet = await read('.tcs-restart-card');
  const noArea = !await see('[data-restart-exit=parked]');
  if (before && !noArea)
    await pick('[data-restart-exit=parked]');
  else
    await pick('[data-restart-skip]');
  check('Deferring one project never shelves its siblings', noArea && area()?.focusRole === 'main' && area().projects.length === 4, { sheet, areaRole: area()?.focusRole ?? 'parked' });
  if (before)
    return;
  await pick('.tcs-bc-btn[data-area-open="' + a + '"]');
  const park = () => pick('[data-set-role="' + a + '|parked"]');
  await park();
  const preview = await read('.tcs-restart-card');
  check('Area preview is honest and non-mutating', preview.includes('港口运维') && preview.includes('4 个项目') && preview.includes('主线') && area()?.focusRole === 'main', preview);
  await capture('scope-preview');
  await pick('[data-restart-skip]');
  assert.equal(area().focusRole, 'main');
  await park();
  await pick('[data-scope-confirm=parked]');
  check('Area action has immediate undo', !area() && await see('[data-scope-undo]'));
  await pick('[data-scope-undo]');
  check('Area undo restores all and original main', area()?.focusRole === 'main' && area().projects.length === 4);
  if (!await see('[data-set-role$="|parked"]'))
    await pick('[data-area-open="' + a + '"]');
  await park();
  await pick('[data-scope-confirm=parked]');
  await pick('[data-restart-skip]');
  if (!await see('[data-unpark-area]') && await see('[data-bc-l0]'))
    await pick('[data-bc-l0]');
  await pick('[data-unpark-area="' + a + '"]');
  await capture('scope-restore');
  await pick('[data-scope-confirm=main]');
  check('Wake restores main rather than silently becoming side', area()?.focusRole === 'main' && area().projects.length === 4);
}

async function shift() {
  await setup('dusk');
  await cadence('shutdown');
  await capture('dusk');
  if (await see('[data-morning-rest] summary'))
    await pick('[data-morning-rest] summary');
  if (await see('[data-change-first] summary'))
    await pick('[data-change-first] summary');
  const text = await read('[data-attention-view=shutdown]');
  check('Dusk surfaces three tomorrow rows and both hard meetings before acting', tomorrow.every(t => text.includes(t)) && text.includes('09:00') && text.includes('11:00') && text.includes('12:00'), text);
  await find('#tcs-first-step').fill(replacement);
  await wait(160);
  await capture('dusk-choice');
  await pick('[data-shutdown-form] [type=submit]', 560);
  const placed = fixture.make().time.tomorrowSlots[0].items.map(x => x.title);
  check('Replace the first, not add a fourth', JSON.stringify(placed) === JSON.stringify([replacement, ...tomorrow.slice(1)]), placed);
  await capture('dusk-applied');
  fixture.reloadMorning();
  await setup('next', 1160, 740, fixture);
  await cadence('morning');
  const top = await capture('next-morning');
  check('Reopened next day after registry rebuild keeps the chosen first', (await read('[data-morning-choice] h2')) === replacement, top.slice(0, 420));
  await setup('plan');
  await cadence('shutdown');
  const sweep = await capture('voice');
  if (await see('[data-capture-id] summary'))
    await pick('[data-capture-id] summary');
  else if (await see('[data-open-sweep]'))
    await pick('[data-open-sweep]');
  const opened = await capture('one-capture');
  check('Single voice line does not open 31 siblings', sweep.includes('东桥钥匙') && opened.includes('东桥钥匙') && !opened.includes('交班 1 ·') && !opened.includes('交班 2 ·'), opened.slice(-440));
  if (await see('[data-inbox-tab=sweep]'))
    await pick('[data-tcs-toggle-inbox]');
  await planning();
  await pick('[data-day-mode=tomorrow]:visible');
  const planned = await capture('placed-tomorrow');
  check('Already placed item never offered again', planned.includes('先校准两台表') && !await see('[data-week-to-tomorrow]') && await see('[data-scheduled-week]') && /已排 12\s*月\s*17\s*日.*下午/.test(planned), planned.slice(-450));
}

async function rhythm() {
  await setup('rhythm');
  await cadence('morning');
  await capture('first-choice');
  const title = await read('[data-morning-choice] h2');
  const alt = [];
  for (let i = 0; i < 3 && await see('[data-choice-next]'); i++) {
    await pick('[data-choice-next]');
    alt.push(await read('[data-morning-choice]'));
    await capture('alternative-' + i);
  }
  check('Change shows different work and an actual reason when available', alt.some(x => !x.includes(title)) && alt.some(x => /停|更新|改过|验收照片|等待/.test(x)), alt);
  await cadence('weekend');
  const week = await capture('weekend');
  check('Weekend shows real occupancy and source facts', /联调/.test(week) && /9 小时|09:00/.test(week) && /上周/.test(week), week.slice(0, 610));
  await cadence('quarter');
  await capture('quarter');
  if (await see('[data-quarter-draft] summary'))
    await pick('[data-quarter-draft] summary');
  const editor = find('[name=antiGoal]');
  await editor.fill('新草稿：本季暂不加装备用灯');
  await wait(280);
  const copy = await capture('quarter-edit');
  check('Quarter separates active version from draft', copy.includes('不同时动两侧栈桥') && /生效/.test(copy) && /草稿/.test(copy) && fixture.make().areas.some(a => a.antiGoal === '不同时动两侧栈桥'), copy.slice(0, 520));
  await cadence('morning');
  await cadence('quarter');
  if (!await see('[name=antiGoal]') && await see('[data-quarter-draft] summary'))
    await pick('[data-quarter-draft] summary');
  check('Quarter edit survives change without silently committing', await find('[name=antiGoal]').inputValue() === '新草稿：本季暂不加装备用灯' && fixture.make().areas.some(a => a.antiGoal === '不同时动两侧栈桥'));
}
try {
  const only = process.argv.find(x => x.startsWith('--only='))?.slice(7).split(',');
  for (const fn of [routes, scope, shift, rhythm]) {
    if (only && !only.includes(fn.name))
      continue;
    try {
      await fn();
    }
    catch (error) {
      await capture('error-' + fn.name).catch(() => { });
      const message = error.stack?.slice(0, 650) ?? error.message;
      check('Complete ' + fn.name, false, message);
      console.error(message);
      process.exitCode = 1;
    }
  }
  check('No browser page errors', errors.length === 0, errors);
}
finally {
  await browser.close();
  finish({ renderer: 'production minified stage-runtime, synthetic clock, isolated Chromium' });
}
