import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { closeSync, cpSync, existsSync as exists, mkdirSync as mkdir, mkdtempSync, openSync, readFileSync as read, realpathSync as real, writeFileSync as write } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import process from 'node:process';
import console from 'node:console';
import { createHash } from 'node:crypto';
process.umask(0o077);
assert.equal(process.platform, 'darwin');
assert.equal(process.versions.node.split('.')[0], '20');
const repo = real(process.cwd());
const lab = mkdtempSync('/private/tmp/tc06-host-');
const source = join(repo, 'apps/logseq-plugin');
assert.ok(exists(join(source, 'dist/index.html')), 'Build the Logseq plugin first.');
for (const dir of ['apps/logseq-plugin', 'scripts'])
    mkdir(join(lab, dir), { recursive: true });
cpSync(join(source, 'dist'), join(lab, 'apps/logseq-plugin/dist'), { recursive: true });
cpSync(join(source, 'package.json'), join(lab, 'apps/logseq-plugin/package.json'));
const guard = `
electron.app.setActivationPolicy('accessory');
electron.app.focus=()=>{};
electron.app.dock?.hide();
for (const method of ['register','registerAll','isRegistered']) electron.globalShortcut[method]=()=>false;
electron.app.on('browser-window-created',(_,w)=>{
  w.hide();
  for (const method of ['show','showInactive','focus']) w[method]=()=>{};
  w.setFocusable(false);
  w.setSkipTaskbar(true);
  w.setContentSize(1400,900);
  w.webContents.setBackgroundThrottling(false);
});
electron.app.on('session-created',s=>{
  s.setPermissionRequestHandler((wc,perm,cb)=>cb(false));
  s.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(d,cb)=>{
    cb({cancel:!['127.0.0.1','localhost'].includes(new URL(d.url).hostname)});
  });
});
`;
// The repository's own sandbox forces the directory picker to the newly
// generated graph and isolates app data, HOME, protocol registration and logs.
const setup = read(join(repo, 'scripts/logseq-sandbox.mjs'), 'utf8')
    .replace('electron.autoUpdater.checkForUpdates', guard + '\nelectron.autoUpdater.checkForUpdates')
    .replaceAll('com.taskcopilot.logseq.sandbox', 'com.taskcopilot.logseq.claritytest')
    .replace('theme: "light"', 'theme: null');
for (const invariant of ['setFocusable(false)', 'filePaths: [paths.graph]', 'os.homedir = () => paths.home'])
    assert.ok(setup.includes(invariant));
const script = join(lab, 'scripts/prepare.mjs');
write(script, setup, { flag: 'wx' });
execFileSync(process.execPath, [script, 'prepare'], { cwd: lab });
const dir = join(lab, 'tmp/logseq-sandbox');
const { root, graph, home, app, profile, evidence, logseqVersion } = JSON.parse(read(join(dir, 'sandbox.json')));
assert.equal(logseqVersion, '0.10.15');
assert.equal(real(root), dir);
for (const item of [graph, home, app, profile, evidence])
    assert.equal(real(item), join(dir, item.slice(dir.length + 1)));
for (const key of ['channel', 'stub-cloud', 'inbox', 'work', 'cache'])
    mkdir(join(root, key));
mkdir(join(home, '.logseq/settings'));
write(join(home, '.logseq/settings/task-copilot-vnext.json'), JSON.stringify({
    disabled: false, tasksEnabled: false, workViewEnabled: true, materialsEnabled: true, materialsAutoCapture: false,
    agentWorkspaceDescriptor: join(root, 'channel/workspace-plugin.json')
}));
write(join(profile, 'configs.edn'), '{:developer-mode true :feature/enable-plugin-system? true :preferred-language "zh-CN" :theme "dark"}\n');
const writePage = (title, body) => write(join(graph, 'pages', title + '.md'), body.trim() + '\n', { flag: 'wx' });
writePage('港口运维', 'PARA:: [[PARA/Area]]\nstate:: active\n- 交接时把栈桥改造与值班记录分开，一页一件事。');
const samples = [
    ['潮位灯巡检', '潮位灯提前亮起，值班室要确认是线路告警还是雨雾反光。', '请东桥班组复核线缆编号，回信后再定检修日。'],
    ['南桥灯控', '等新灯罩到货。', '对比两张图纸，再给电工送去。'],
    ['栈桥切换方案', '夜班窗口只有九十分钟；栈桥两端仍要通车。先把控制流和图像流分开迁移。', '先保留一条回退通道，观察两轮靠泊后再撤旧路。'],
    ['数据归档', '先校验一周，再清理老副本。', '和夜班多对一组校验值，再签字。'],
    ['值班小册', '请把所有抽屉都关好。', '补上开闭店的钥匙交接。'],
    ['胶片扫描', '河堤那卷有两张曝光不足。', '等店里回电话再取。']
];
for (const [i, [title, body, second]] of samples.entries()) {
    writePage(title, 'PARA:: [[PARA/Project]]\nAreas:: [[港口运维]]\nstate:: active\n\n- ' + body + '\n  id:: 655a1001-1682-4a02-aa01-024303a9600' + i + '\n- ' + second + '\n  id:: 655a1001-1682-4a02-aa01-024303a9610' + i);
}
const day = new Date();
const date = [day.getFullYear(), day.getMonth() + 1, day.getDate()].map(n => String(n).padStart(2, '0')).join('_');
write(join(graph, 'journals', date + '.md'), '- 早班交接：窗口已定，先把 [[栈桥切换方案]] 写完。\n- 现场记录：第一轮切换结束先别拆旧线。\n', { flag: 'wx' });
const childenv = { HOME: home, CFFIXED_USER_HOME: home, TMPDIR: join(root, 'cache'), PATH: dirname(process.execPath) + ':/usr/bin:/bin', LC_ALL: 'en_US.UTF-8', LANG: 'en_US.UTF-8', TASK_COPILOT_DISABLE_APPLE_CALENDAR: '1', DEEPSEEK_EXECUTOR_ENABLED: 'false', TASK_COPILOT_PROFILE: 'sandbox', TASK_COPILOT_STATE_DIR: join(root, 'channel') };
for (const key of Object.keys(process.env))
    if (/^(?:DEEPSEEK_|TASK_COPILOT_)/.test(key))
        delete process.env[key];
Object.assign(process.env, childenv);
const { startWorkspaceServer } = await import(pathToFileURL(join(repo, 'apps/task-copilot-cli/src/workspace-server.ts')));
const companion = async () => startWorkspaceServer({
    stateDirectory: join(root, 'channel'), stageWorkspaceDirectory: join(root, 'work'), inboxDirectory: join(root, 'inbox'), icloudInboxDirectory: join(root, 'stub-cloud'),
    watchIcloud: false, appleCalendar: { disabled: true, runOsascript: async () => { throw Error('disabled for QA'); } },
    activateLogseq: async () => ({ activated: false, pid: null, appPath: null }),
    reading: { dshAvailable: async () => false, fetchImpl: async () => { throw Error('network disabled'); } }
});

async function start() {
    const probe = createServer();
    await new Promise((ok, no) => { probe.once('error', no); probe.listen(0, '127.0.0.1', ok); });
    const port = probe.address().port;
    await new Promise(ok => probe.close(ok));
    const fd = openSync(join(evidence, 'lab-electron.log'), 'a', 0o600);
    const child = spawn(join(app, 'Contents/MacOS/Logseq'), ['--user-data-dir=' + profile, '--remote-debugging-port=' + port, '--remote-debugging-address=127.0.0.1', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'], { cwd: root, env: childenv, stdio: ['ignore', fd, fd] });
    closeSync(fd);
    child.on('error', err => console.error(err.message));
    write(join(evidence, 'owned.json'), JSON.stringify({ pid: child.pid, port, date, logseqVersion, pluginSHA256: createHash('sha256').update(read(join(lab, 'apps/logseq-plugin/dist/index.js'))).digest('hex') }));
    return child;
}
let srv = await companion(), electron = await start();
console.log('QA_LAB=' + lab);

async function closeApp() {
    if (electron.exitCode === null && electron.signalCode === null)
        electron.kill('SIGTERM');
    for (let i = 0; i < 80 && electron.exitCode === null && electron.signalCode === null; i++)
        await wait(100);
    assert.ok(electron.exitCode !== null || electron.signalCode !== null, 'isolated host still running');
}
const shutdown = async () => { await closeApp(); if (srv)
    await srv.close(); };
for (const s of ['SIGINT', 'SIGTERM'])
    process.once(s, async () => { await shutdown(); process.exit(0); });
let command = '';
try {
    for (;;) {
        if (exists(join(root, 'control'))) {
            const value = read(join(root, 'control'), 'utf8');
            if (value !== command) {
                command = value;
                const key = value.trim().split(' ')[0];
                if (key === 'offline' && srv) {
                    await srv.close();
                    srv = null;
                }
                else if (key === 'online' && !srv)
                    srv = await companion();
                else if (key === 'relaunch') {
                    await closeApp();
                    electron = await start();
                }
                else if (key === 'stop')
                    break;
                write(join(root, 'ack'), value);
            }
        }
        await wait(125);
    }
}
finally {
    await shutdown();
}
