/* global document, window, getComputedStyle, innerWidth, innerHeight */
/** Real browser rendering of synthetic, aged data. Not a replacement for a native Logseq run.
 * Run from repo root, Node 20, with PW_MODULE=.../playwright/index.mjs and CHROME_BIN=... .
 */
import assert from "node:assert/strict";
import console from "node:console";
import { Buffer } from "node:buffer";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

assert.equal(process.versions.node.split(".")[0], "20");
assert.ok(process.env.PW_MODULE && process.env.CHROME_BIN, "set PW_MODULE and CHROME_BIN");
const { chromium } = await import(pathToFileURL(resolve(process.env.PW_MODULE)).href);
const repo = process.cwd();
const { build } = createRequire(join(repo,"package.json"))("esbuild");
const out = await mkdtemp(join(tmpdir(),"tc-warm-pressure-"));
const previous = process.argv.includes("--before");
console.log("Pressure evidence:", out);
const implementation = await build({
  entryPoints: [join(repo, "packages/stage-runtime/src/index.ts")],
  format: "esm", bundle:true, platform:"node", target:"node20", write:false,
});
const runtime = await import("data:text/javascript;base64," + Buffer.from(implementation.outputFiles[0].contents).toString("base64"));
const { StageEngine, TimeEngine, reflectToday, dateKeyFromMs, weekKeyFor } = runtime;

function fixture() {
  const now = new Date(2026,11,16,8,10,0).getTime();
  const day = 86400000;
  const graphId = "graph:/synthetic-harbour";
  const titles = ["栈桥切换方案","潮位灯巡检","雨棚图纸","试航手册","跨年照片","山房书架","岛上读书会","清点冬衣"];
  const catalog = [{ schemaVersion:1, graphId, graphName:"港湾", refreshedAt:now, works:titles.map((title,i)=>({
    workRef:{kind:"logseq",graphId,rootUuid:"65000001-4231-4000-b091-" + String(i+1).padStart(12,"0"),sourceKind:"page"},
    title,objectType:"Project",location:i<4?"港口运维":"家与生活",updatedAt:now-(i===0?7:i%4+1)*day,
  })) }];
  const ref=catalog[0].works[0].workRef;
  const keys=catalog[0].works.map(x=>JSON.stringify(x.workRef));
  const stage=new StageEngine();
  const pick=stage.proposeAreas({agent:"local-test",catalog,areas:[
    {name:"港口运维",focusRole:"main",workKeys:keys.slice(0,4),quarterGoal:"先做到交班时能从容撤回旧线，再谈加快切换。",antiGoal:"不同时动两侧栈桥",weeklyMinimum:"每周跟一班夜潮"},
    {name:"家与生活",focusRole:"side",workKeys:keys.slice(4),quarterGoal:"留下每个月的一张合影。"}
  ]});
  stage.resolveProposals([{proposalId:pick.id,action:"accept"}],now-8*day);
  const areaId=stage.getRegistry().areas.find(x=>x.name==="港口运维").id;
  const time = new TimeEngine(undefined,now-8*day);
  const project={areaId,projectWorkKey:keys[0],workRef:ref};
  time.startFocus({...project,title:titles[0],slotId:"morning"},now-7*day-25*60000);
  time.finishFocus({stopNote:"先核旧线，再拆保护盖。东侧还在等验收照片，下一步是对照栈桥图纸确认水位传感器的安装高度。",lastBlockUuid:"655a1001-1682-4a02-aa01-024303a96002"},now-7*day);
  const old=["带回巡检表","复印交接卡","看潮位灯图","找旧开关","去西桥","校表","约安检"];
  old.forEach((title,i)=>time.placeDayItem({title,slotId:["morning","afternoon","evening"][i%3],date:dateKeyFromMs(now-(i%4+3)*day),overflowMode:"stack"},now-3*day));
  time.addWeekMove({...project,title:"核对栈桥撤线条件",weekKey:weekKeyFor(dateKeyFromMs(now))},now-3*day);
  time.placeDayItem({...project,title:"栈桥切换方案",slotId:"morning",date:dateKeyFromMs(now)},now-3*day);
  const fragment=["西侧怕雨，给接头加一层护套","下次拍摄先带色卡","把图纸摊开照一张","把便签夹在值班本里","补一张夹层草图","在值守表旁加一列潮高","拆箱前看封条","问清进场路线"];
  const scenes=["北门","桥面","库房","引桥","渡口","塔下","码头"];
  const inbox=Array.from({length:50},(_,i)=>({
    id:"in-"+i, status:"new",createdAt:now-1000*(100+i),updatedAt:now-1000*(100+i),
    sourceLabel:"日记",sourceType:"journal",
    text:i===1?"答应叶班长 12 月 18 日交付复核图":i===47?"答应阿舟明天回电，确认最后一班潮":scenes[i%7]+" · "+fragment[i%8],
    pocketHint:i===1||i===47?"commit":i%3?"spark":"sweep"
  }));
  const trace=[
    "读完夜班交接记录，先留一根旧线。",
    "潮位表的时钟比值班记录慢了整整十一分钟。取样时间不能直接拿来算失败率，约好了明天和现场校时，再补雨后那一班的证据。",
    "给阿舟回了电话。",
  ];
  const make=()=>{
    const clock = time.buildSnapshot(now,[],{status:"disabled",eventCount:0,footprintCalendarEnabled:false,footprintCalendarName:"测试",checkedAt:now});
    const reflection=reflectToday({date:clock.today,graphId,focus:clock.recentFocusRecords,journal:{graphId,blocks:trace.map((text,i)=>({blockUuid:"journal-"+i,text,at:now-i*20000}))}});
    return stage.buildSnapshot(catalog,inbox,now,undefined,undefined,clock,{reflection});
  };
  const snap=make();
  const age=snap.areas.flatMap(a=>a.projects).find(p=>p.title===titles[0])?.recencyDays;
  const counts={gap:snap.time.workbenchGapDays,age,carry:snap.time.carryoverItems.length,received:snap.inbox.length,commit:snap.inbox.filter(x=>x.pocket==="commit").length};
  assert.deepEqual(counts,{gap:3,age:7,carry:7,received:50,commit:2});
  const actions=[];
  function dispatch(action){
    actions.push(action.type==="time"?action.action.type:action.type);
    if (action.type==="time") time.applyAction(action.action,now);
    else stage.applyUserAction(action,{catalog,inbox,now});
    return make();
  }
  return {counts,dispatch,make,actions};
}

function stats() {
  const root=document.querySelector(".tcs-root");
  if (!root) throw Error("missing stage");
  function painted(el) {
    for(let n=el;n;n=n.parentElement){
      const css=getComputedStyle(n);
      if (Number(css.opacity)<0.1 || css.visibility==="hidden" || css.display==="none") return false;
    }
    const r=el.getBoundingClientRect();
    if(!r.width || !r.height) return false;
    const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
    return el.contains(hit);
  }
  const visible=[...root.querySelectorAll("button,summary,input:not([type=hidden]),textarea")].filter(painted);
  return {
    viewport:[innerWidth,innerHeight],
    theme:root.dataset.theme,
    colors:["--tcs-bg","--tcs-fg","--tcs-muted"].map(k=>getComputedStyle(root).getPropertyValue(k).trim()),
    firstScreen:visible.length,
    visible:visible.map(e=>e.innerText?.trim()||e.placeholder||e.getAttribute("aria-label")||"input"),
    exposedOldActions:visible.filter(e=>e.hasAttribute("data-carryover")).length,
    folded:root.querySelector("[data-prior-plans]")?.open===false,
    promises:[...root.querySelectorAll("[data-pinned-commitment]")].map(e=>e.innerText),
    current:root.querySelector("[data-cadence][aria-current=page]")?.dataset.cadence,
    restartVisible:!!root.querySelector(".tcs-restart-card"),
    horizontal:Math.max(document.documentElement.scrollWidth-innerWidth,root.scrollWidth-root.clientWidth,0),
    selected:document.activeElement?.dataset.cadence,
    text:root.innerText.replace(/\n+/gu," · ").slice(0,1200),
  };
}

const assets=await build({
  stdin:{
    contents:`import {mountSharedStageView} from "./packages/stage-runtime/src/index.ts";
      const view=mountSharedStageView(document.querySelector("main"),{
        source:"logseq",showCloseButton:true,showStandaloneButton:true,
        dispatch:action=>window.dispatchFixture(action),
        onOpenTargetInLogseq:target=>window.observeOpen(target.workRef.rootUuid),
        onOpenWork:target=>window.observeOpen(target.workRef.rootUuid),
        onDiscussInDsh:()=>{throw Error("unexpected external discussion");},
      });
      view.update(window.initialFixture);`,
    resolveDir:repo
  },platform:"browser",bundle:true,write:false,format:"iife",target:"chrome110",
});
const browser=await chromium.launch({executablePath:process.env.CHROME_BIN,headless:true,args:["--disable-background-networking"]});
const results={browser:browser.version(),node:process.version,mode:previous?"before":"candidate",samples:[],errors:[]};
const capture=async(page,name)=>{
  await page.waitForTimeout(390);
  const row=await page.evaluate(stats);
  await page.screenshot({path:join(out,name+".png"),animations:"disabled",scale:"css"});
  results.samples.push({...row,name});
  console.log(name, row.current ?? "-", row.firstScreen+" visible", row.horizontal+"px overflow",row.promises[0]?.slice(0,50)??"");
  return row;
};
try{
  for(const [width,height] of [[1160,740],[758,610]]){
    const state=fixture(),reads=[];
    results.input=state.counts;
    const page=await browser.newPage({viewport:{width,height},colorScheme:"dark",timezoneId:"Asia/Shanghai",locale:"zh-CN"});
    await page.clock.setFixedTime(new Date("2026-12-16T08:10:00+08:00"));
    page.setDefaultTimeout(4200);
    page.on("pageerror",err=>results.errors.push(err.message));
    await page.route("**/*",r=>r.abort());
    await page.setContent('<!DOCTYPE html><html lang="zh-CN" data-wb-theme="dark"><meta charset="utf-8"><style>html,body,main{margin:0;width:100%;height:100%}</style><body><main></main></body></html>');
    await page.exposeFunction("dispatchFixture",state.dispatch);
    await page.exposeFunction("observeOpen",uuid=>reads.push(uuid));
    await page.evaluate(snapshot=>{window.initialFixture=snapshot;},state.make());
    await page.addScriptTag({content:assets.outputFiles[0].text});
    const first=await capture(page,width+"-first");
    const click=async selector=>{await page.locator(selector).first().click();await page.waitForTimeout(220);};
    if (previous) {
      if(first.restartVisible) await click("[data-restart-skip]");
      await click('[data-tcs-tab="today"]');
      await capture(page,width+"-planning");
      await page.close();
      continue;
    }
    assert.equal(first.theme,"dark");
    assert.equal(first.restartVisible,false);
    assert.equal(first.exposedOldActions,0);
    assert.equal(first.current,"morning");
    assert.equal(first.horizontal,0);
    assert.ok(first.firstScreen<21);
    assert.match(first.text,/阿舟/u);
    assert.doesNotMatch(first.text,/固定日程 空|约 [234]h 可用|台账/u);
    const dock=page.locator('[data-cadence="morning"]');
    await dock.focus();
    await page.keyboard.press("ArrowRight");
    const browsing=await page.evaluate(stats);
    assert.equal(browsing.current,"morning");
    assert.equal(browsing.selected,"shutdown");
    await page.keyboard.press("Enter");
    for(const id of ["shutdown","reflect","weekend","quarter","morning"]){
      if(id==="weekend")await click("[data-close-reflect]");
      if(id!=="shutdown")await click('[data-cadence="'+id+'"]');
      const line=await capture(page,width+"-"+id);
      assert.equal(line.current,id);
      assert.equal(line.horizontal,0);
    }
    await click("[data-pinned-commitment] summary");
    await click("[data-open-commit-pocket]");
    const all=await capture(page,width+"-both-promises");
    assert.match(all.text,/叶班长/u);
    assert.match(all.text,/阿舟/u);
    const inbox=page.locator("[data-tcs-toggle-inbox]");
    if(await inbox.isVisible())await click("[data-tcs-toggle-inbox]");
    await click("[data-open-planning]");
    await click('[data-tcs-tab="today"]');
    const plan=await capture(page,width+"-planning");
    assert.equal(plan.folded,true);
    assert.equal(plan.exposedOldActions,0);
    assert.match(plan.text,/日历未连接/u);
    assert.equal(plan.horizontal,0);
    const entry=page.locator("[data-day-resume]").first();
    const center=async()=>entry.evaluate(btn=>{
      const r=btn.getBoundingClientRect();
      const covering=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
      return {left:Math.round(r.left),top:Math.round(r.top),width:Math.round(r.width),height:Math.round(r.height),className:covering?.className,own:btn.contains(covering)};
    });
    const fresh=await center();
    results.samples.at(-1).firstResumeHit=fresh;
    assert.equal(fresh.own,true,"Today's first entry is obscured by "+fresh.className);
    await click("[data-prior-plans] summary");
    assert.equal(await page.locator("[data-prior-plans] [data-carryover]").count(),21);
    await click("[data-prior-plans] summary");
    // Scrolling to the older rows can put the header outside the viewport.
    // Use the same scroll-into-view as a normal click, never a forced click.
    await entry.scrollIntoViewIfNeeded();
    const hit=await center();
    results.samples.at(-1).resumeHit=hit;
    assert.equal(hit.own,true,"Today's entry is obscured by "+hit.className);
    await click("[data-day-resume]");
    assert.deepEqual(reads,["65000001-4231-4000-b091-000000000001"]);
    assert.equal(state.make().time.activeFocus,null);
    assert.equal(state.make().time.carryoverItems.length,7);
    assert.ok(state.actions.every(name=>name==="set-viewport"),"reading views must not silently write a plan");
    results.samples.at(-1).actions=state.actions;
    results.samples.at(-1).openRequests=reads;
    await page.close();
  }
  assert.deepEqual(results.errors,[]);
  results.completed=true;
}finally{
  await browser.close();
  await writeFile(join(out,"pressure.json"),JSON.stringify(results,null,2)+"\n");
}
