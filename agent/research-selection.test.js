import test from 'node:test';
import assert from 'node:assert/strict';
import {limitEvidence} from './limit-discovery.js';
import {venueFlags} from './value-policy.js';
import {mayConfirm,researchPageCount,researchToken} from './research-confirmation.js';
import {processResearchStep,researchDetails,startResearch} from './portfolio-research.js';
import {selectWithReserves} from './research-selection.js';

const copy=structuredClone;
const slot=(i,active=false)=>({_id:'slot-'+i,collectionName:'Gift',backdropNames:['Black'],modelNames:['M'+i],
 portalsAutobuy:active,portalsAutobuyQuantity:active?1:0,portalsAutobuyMaxPrice:40,...venueFlags(active?'mrkt':null)});
const target=model=>({collection:'Gift',model,backdrop:'Black'});
const pick=(i,collection='Gift')=>({...target('New'+i),collection,ceiling:40,
 value:{market:'mrkt',mode:'limit',week:5,day:1,score:100-i,watch:true,price:40,exit:45,net:2.9,buyFee:.03,sellFee:.02,transfer:0}});

test('only real, unoccupied Black combinations can reach the dynamic primary and backup lists',()=>{
 const slots=[slot(1,true),slot(2,true),slot(3),slot(4)];
 slots[0].collectionName='Chill Flame';
 const active={...pick(-1),model:'M2'};
 const unsafe=[{...pick(-5),paperOnly:true},{...pick(-4),backdrop:'Onyx Black'},{...pick(-3),model:'M1',collection:'Chill Flame',ceiling:20}];
 const qualified=[...unsafe,active,pick(0),pick(0),pick(1,'Chill Flame'),pick(2,'Chill Flame'),pick(3,'Chill Flame'),
  ...Array.from({length:14},(_,i)=>pick(i+4))];
 const result=selectWithReserves({slots,qualified,balance:80});
 assert.deepEqual(result.selected.map(r=>r.model),['New0','New1','M2']);
 assert.equal(result.reserves.length,10);
 assert.deepEqual(result.reserves.map(r=>r.model),['New2','New4','New5','New6','New7','New8','New9','New10','New11','New12']);
 assert.equal(selectWithReserves({slots,qualified,balance:80,reviewBalance:25}).reserves.length,0);
});

async function setup({count=32,enabled=31,available=14}={}){
 const now=Date.now();
 const slots=Array.from({length:count},(_,i)=>({...slot(i,i<enabled),collectionName:'Active '+Math.floor(i/3)}));
 const plan={id:'old',status:'completed',rows:slots.filter(s=>s.portalsAutobuy).map((s,i)=>({
  slot:i+1,subscriptionId:s._id,collection:s.collectionName,model:s.modelNames[0],backdrop:'Black',
  pricing:'competitive',ceiling:43,minWeek:8,minDay:2}))};
 const inventory=()=>copy(slots);
 const sales=(collection,model)=>[30,60,92].map((h,i)=>({...target(model),collection,number:i+1,market:'mrkt',
   normalizedPrice:50,soldAt:new Date(now-h*3600000).toISOString()}));
 const catalog=Array.from({length:Math.ceil(available/3)},(_,group)=>{
  const collection='Gift '+group;
  const combinations=Array.from({length:Math.min(3,available-group*3)},(_,i)=>{
   const r={...target('Winter'+(group*3+i)),collection};
   return {...r,week:{count:3},day:{count:0},distinctWeek:3,limitEvidence:limitEvidence(r,sales(collection,r.model),now)};
  });
  return {complete:true,collection,combinations};
 });
 const sent=[],queue=[],calls=[];let run=null;
 const deps={store:{isPaused:async()=>false,acquireCatalogLease:async()=>1,releaseCatalogLease:async()=>{},
  getActiveResearchPlan:async()=>copy(plan),getResearchRun:async()=>copy(run),saveResearchRun:async r=>{run=JSON.parse(JSON.stringify(r));}},
  key:'test',accountReader:async path=>{
   calls.push(path);
   assert.ok(['/user/me','/user/subscriptions'].includes(path));
   return {ok:true,data:path==='/user/me'?{tonBalance:100}:inventory()};
  },enqueue:async(_,m)=>queue.push(m),send:async(text,options)=>sent.push({text,options}),
  scan:async(_,{offset})=>({catalogTotal:catalog.length,startedAt:new Date(now).toISOString(),collections:[catalog[offset]]}),
  variantReader:async(collection,model)=>({ok:true,complete:true,day:{count:0},week:{count:3,q1:50},valueSales:sales(collection,model),historyDays:30}),
  supplyReader:async()=>({}),marketReader:async(collection,key,fetcher,wait,backdrop,model,opts)=>{
   assert.ok(opts.retryMissing&&opts.captureListings&&opts.parallelBooks);
   return {ok:true,...target(model),collection,rows:['tg','mrkt','onchain','portals'].map(market=>{
    const listings=market==='mrkt'?[{price:51,number:105},{price:52,number:109}]:[];
    return {market,observedAt:Date.now(),floor:listings[0]?.price??null,count:listings.length,listings};
   })};
  }};
 await startResearch({...deps,all:true});
 const drain=async()=>{while(queue.length)await processResearchStep(queue.shift(),deps);};
 return {slots,queue,drain,calls,sent,deps,get run(){return run;}};
}

test('a 31/32 account gets one approved addition plus ten separate backup candidates',async()=>{
 const f=await setup();await f.drain();
 const {run}=f;
 assert.equal(run.slotTarget,32);
 assert.equal(run.partialPreview.active,31);
 assert.equal(run.partialPreview.additions.length,1);
 assert.equal(run.partialPreview.additions[0].slot,32);
 assert.equal(run.reserves.length,10);
 assert.equal(run.partialPreview.reserves.length,10);
 assert.ok(run.reserves.every(r=>r.fallbackAllowed&&r.fallbackSnapshot?.floor===51));
 assert.equal(researchPageCount(run),2);
 assert.match(researchDetails(run,1),/Запасной 10\./);
 assert.ok(mayConfirm(run));
 const changed=copy(run);
 changed.reserves.reverse();
 assert.notEqual(researchToken(changed),researchToken(run));
 assert.match(f.sent.map(m=>m.text).join('\n'),/Основных позиций 32\/32.*Запасных 10\/10/);
 assert.ok(f.sent.at(-1).options.reply_markup.keyboard.flat().some(b=>b.text.includes(researchToken(run))));
 assert.ok(f.sent.every(m=>m.text.length<=3800));
 assert.equal(f.calls.filter(p=>p==='/user/subscriptions').length,2);
});

test('newly added free slots are included at the final read before a plan is sent',async()=>{
 const f=await setup({count:3,enabled:2});
 f.slots.push(slot(3),slot(4));
 await f.drain();
 assert.equal(f.run.slotTarget,5);
 assert.equal(f.run.partialPreview.additions.length,3);
 assert.equal(f.run.partialPreview.reserves.length,10);
 assert.ok(mayConfirm(f.run));
});

test('an order manually disabled during research is never offered as a fresh vacancy',async()=>{
 const f=await setup({count:4,enabled:2});
 f.slots[0]={...slot(0),collectionName:f.slots[0].collectionName};
 await f.drain();
 assert.match(f.run.partialPreview.error,/изменились/);
 assert.equal(mayConfirm(f.run),false);
 assert.ok(f.sent.every(m=>!m.text.includes('/confirmplan')));
});

test('fully occupied inventory can still receive a backup-only proposal without extra writes',async()=>{
 const f=await setup({count:5,enabled:5,available:7});
 await f.drain();
 assert.equal(f.run.selected.length,0);
 assert.equal(f.run.partialPreview.additions.length,0);
 assert.equal(f.run.partialPreview.reserves.length,7);
 assert.equal(mayConfirm(f.run),true);
 assert.match(f.sent.map(m=>m.text).join('\n'),/Основных позиций 5\/5.*Запасных 7\/10/);
});

test('manual final delivery resumes at the first unsent part without rescanning or publishing any bid',async()=>{
 // Short reports omit unchanged rows. Use actual additions to force a split.
 const f=await setup({count:75,enabled:15,available:72});
 const original=f.deps.send;
 let failed=false;
 f.deps.send=async(text,options)=>{
  if(f.run.status==='insufficient'&&f.run.reportPartsSent===1&&!failed){failed=true;throw Error('offline');}
  await original(text,options);
 };
 await assert.rejects(f.drain(),/offline/);
 assert.equal(f.run.reportPartsSent,1);
 const before=f.sent.length;
 const count=f.calls.length;
 const saved={run:f.run.id,index:f.run.index-1};
 await processResearchStep(saved,f.deps);
 assert.equal(f.calls.length,count);
 assert.ok(f.sent.length>before);
 assert.ok(f.run.notifiedAt);
 const after=f.sent.length;
 await processResearchStep(saved,f.deps);
 assert.equal(f.sent.length,after);
});
