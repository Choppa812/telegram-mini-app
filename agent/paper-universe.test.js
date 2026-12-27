import test from 'node:test';
import assert from 'node:assert/strict';
import {handlePaper,processPaperStep,startPaper} from './paper-runner.js';
import {paperPlanText,planEvidence,allocateStudy,updateDiscovery,auditInventory} from './paper-universe.js';
import {menuKeyboard} from './bot-menu.js';

const now=Date.now();
function setup(slots=32){
 let job,state,paused=false;
 const queue=[],out=[],data=[],paths=[];
 const store={getPaperJob:async()=>structuredClone(job),savePaperJob:async j=>{job=structuredClone(j);},
  getPaper:async()=>state,getResearchRun:async()=>null,paperSince:async()=>0,isPaused:async()=>paused,
  acquirePaperLease:async()=>1,releasePaperLease:async()=>{},savePaperSlice:async(id,i,d)=>{data[i]=d;},
  readPaperSlices:async()=>data,finishPaper:async s=>{state=s;job=null;return 1;}};
 const reader=async path=>{
  paths.push(path);
  return {ok:true,data:path==='/user/me'?{tonBalance:100,isAutobuyEnabled:true}:Array.from({length:slots},(_,i)=>({_id:String(i)}))};
 };
 const sales=(collection,model)=>[1,35,110,220].map((h,i)=>({market:'portals',slug:collection+'-'+(i+1),normalizedPrice:50,
  soldAt:new Date(now-h*3600000).toISOString(),collectionName:collection,modelName:model,backdropName:'Black'}));
 const deps={store,reader,ownerId:'1',clock:()=>now,now,enqueue:async(topic,msg)=>{assert.equal(msg.kind,'paper');queue.push(msg);},
  send:async text=>{out.push(text);},collections:async()=>Array.from({length:40},(_,i)=>'Example'+i),
  collection:async(collection,key,{cursor})=>({complete:!!cursor,cursor:cursor?undefined:{page:1},modelsComplete:true,pages:1,
   models:[{collection,model:'Winter',backdrop:'Black',sales:sales(collection,'Winter').slice(cursor?1:0,cursor?3:1)},
    ...cursor?[]:[{collection,model:'Summer',backdrop:'Black',sales:[]}]]}),
  variantReader:async (c,m)=>({ok:true,complete:true,historyDays:30,sales:sales(c,m).slice(0,3),valueSales:sales(c,m)}),
  marketReader:async(c,key,fetcher,wait,b,m)=>({ok:true,collection:c,model:m,backdrop:b,rows:['tg','mrkt','onchain','portals'].map(market=>({
     market,observedAt:now,count:2,floor:50,distinctNearFloor:2,listings:[{number:98,price:50},{number:99,price:50}]}))})};
 return {queue,out,data,paths,deps,state:()=>state,pause:()=>{paused=true;}};
}
const command=(text,id=1)=>({update_id:1,message:{text,chat:{type:'private',id:1},from:{id}}});
test('only an exact public gift ID with no upgrade resolves a missing catalogue, without sharing secrets',async()=>{
 const names=['A','B','C'], ids=['1234567891111111111','1234567891111111112','1234567891111111113'];
 const u={missing:names};
 const result=await auditInventory(u,{key:'test-private-key',
  reader:async()=>({ok:true,data:names.map((name,i)=>({name,telegramId:ids[i]}))}),
  publicFetch:async(url,options)=>{
   assert.equal(url,'https://api.changes.tg/dates');assert.equal(options.headers,undefined);
   assert.doesNotMatch(JSON.stringify(options),/test-private-key/);
   return {ok:true,json:async()=>[{id:ids[0],upgradable:false,upgradableAt:null},{id:ids[1],upgradable:true}]};
  }});
 assert.deepEqual(result.ordinary,['A']);
 assert.deepEqual(result.missing,['B','C']);
 assert.deepEqual(u.missing,names);
});
test('catalog migration keeps verified names and schedules missed names exactly once',()=>{
 const u={index:3,incomplete:['A','C'],names:['A','B','C','D','E'],models:42,cursor:{page:30}};
 updateDiscovery(u);updateDiscovery(u);
 assert.deepEqual(u.names,['B','D','E','A','C']);
 assert.equal(u.index,1);
 assert.equal(u.names[u.index],'D');
 assert.equal(u.cursor.page,30);
 assert.equal(u.models,42);
});
test('full paper selection traverses every collection and model including empty ones, without needing a live plan',async()=>{
 const t=setup();
 assert.equal(await handlePaper(command('/paperall',2),t.deps),false);
 assert.equal(t.queue.length,0);
 assert.equal(await handlePaper(command('/paperall'),t.deps),true);
 assert.equal(t.queue.length,0);
 assert.equal(await startPaper({...t.deps,source:'catalog'}),'started');
 // Pending jobs from older deployments can still have this flag set.
 await t.deps.store.savePaperJob({...await t.deps.store.getPaperJob(),notify:true});
 const first=t.queue[0];
 for(let i=0;t.queue.length&&i<80;i++)await processPaperStep(t.queue.shift(),t.deps);
 await processPaperStep(first,t.deps);
 const state=t.state();
 assert.deepEqual(t.paths,['/user/me','/user/subscriptions']);
 assert.deepEqual([state.universe.models,state.universe.traded,state.universe.read,state.universe.accepted],[80,40,40,40]);
 assert.equal(state.proposed.signals.length,32);
 assert.equal(state.proposed.open.length,0);
 assert.equal(state.proposed.cashNano,100e9);
 assert.equal(t.out.length,0);
 assert.equal(menuKeyboard().keyboard.flat().some(b=>b.text==='Виртуальные ставки'),false);
 await handlePaper(command('Виртуальные ставки'),t.deps);
 assert.equal(t.out.length,0);
 assert.match(paperPlanText(state),/32\. Example/);
 assert.match(paperPlanText(state),/без них — 40/);
 assert.equal(state.proposed.signals.filter(r=>r.week===3&&r.day===1&&r.entries===0).length,32);
 assert.match(paperPlanText(state),/1\/3 · в лимите 0/);
 assert.equal(t.queue.length,0);
});
test('reporting recovers only verified measurements of the same sweep and does not change saved signals',async()=>{
 const signal={armedAt:10,collection:'Toy',model:'Gold',backdrop:'Black',market:'portals',price:3,exit:5,tier:'reserve'};
 const snapshot={ids:['abc'],coverage:{total:1},lastAt:10,universe:{eligible:1},proposed:{signals:[signal]}};
 const value={...signal,paperOnly:true,day:0,week:3,entries:1};
 const store={readPaperSlices:async id=>{assert.equal(id,'abc');return [{evaluated:true,candidate:{...signal,value}}];}};
 assert.equal((await planEvidence(snapshot,store)).proposed.signals[0].entries,1);
 assert.equal(signal.entries,undefined);
 value.price=4;
 assert.equal((await planEvidence(snapshot,store)).proposed.signals[0].week,undefined);
 value.price=3;
 snapshot.lastAt=11;
 assert.equal(await planEvidence(snapshot,store),snapshot);
});
test('allocation keeps occupied slots, removes duplicates and counts held Chill Flame against the maximum',()=>{
 const make=(collection,model)=>({collection,model,backdrop:'Black',value:{tier:'reserve',score:4,paperOnly:true,market:'portals',price:5,exit:10,week:5}});
 const held={...make('Chill Flame','held'),slot:'2'};
 const rows=[held,...[1,2,3,4].map(m=>make('Chill Flame',String(m))),make('Gift','one'),make('Gift','two')];
 const picked=allocateStudy(rows,4,{open:[held]});
 assert.deepEqual(picked.map(s=>s.slot),['1','3','4']);
 assert.equal(picked.filter(s=>s.collection==='Chill Flame').length,2);
 assert.ok(!picked.some(s=>s.model==='held'));
});
test('pause during discovery stops the queue with no result or notification',async()=>{
 const t=setup();await startPaper({...t.deps,source:'catalog'});t.pause();
 await processPaperStep(t.queue.shift(),t.deps);
 assert.equal(t.queue.length,0);assert.equal(t.out.length,0);assert.equal(t.state(),undefined);
});
