import test from 'node:test';
import assert from 'node:assert/strict';
import {processResearchStep,startResearch} from './portfolio-research.js';
import {planView} from './bot-views.js';
import {handleCommand} from './control.js';
import {startResearchApply,processResearchApply} from './research-apply.js';
import {previousKey,researchToken} from './research-confirmation.js';
import {VALUE_VERSION,venueFlags} from './value-policy.js';
import {applyStatus} from './apply-status.js';

const clone=v=>JSON.parse(JSON.stringify(v));
async function setup({existing=false,scheduled=false,weak=false}={}){
 const live=Array.from({length:32},(_,i)=>({_id:String(i),portalsAutobuy:i<9,
   ...venueFlags(i<9?'mrkt':null),modelNames:['M'+i],collectionName:i===1||i>=9?'Gift':'Other '+Math.floor(i/3),backdropNames:['Black'],
   portalsAutobuyQuantity:i<9?1:0,portalsAutobuyMaxPrice:40}));
 const model=existing?'M1':'Other';
 const now=Date.now();
 let active={id:'previous',status:'completed',rows:live.map((s,i)=>({
  slot:i+1,subscriptionId:s._id,collection:s.collectionName,model:s.modelNames[0],backdrop:'Black',
  pricing:'competitive',ceiling:50,minWeek:8,minDay:2}))};
 let run=null,paused=false;
 const sent=[],queue=[],saved=[];
 const store={
  acquireCatalogLease:async()=>1,releaseCatalogLease:async()=>{},isPaused:async()=>paused,
  acquireBidLease:async()=>1,releaseBidLease:async()=>{},
  getActiveResearchPlan:async()=>clone(active),saveActiveResearchPlan:async p=>{active=clone(p);saved.push(clone(p));},
  getResearchRun:async()=>clone(run),saveResearchRun:async r=>{run=clone(r);}};
 const accountReader=async path=>({ok:true,data:path==='/user/me'?{tonBalance:100}:clone(live)});
 const args={store,key:'test',accountReader,reader:accountReader,ownerId:'42',
  enqueue:async(_,m)=>queue.push(m),send:async(text,options)=>sent.push({text,options})};
 await startResearch({...args,all:true,scheduledDay:scheduled?'2026-12-22':undefined});
 assert.equal(run.previousKey,previousKey(active));
 const name={collection:'Gift',model,backdrop:'Black'};
 const sales=[2,10,46,70,25,29,34,40,45].map((h,i)=>({
   slug:'Gift-'+(i+1),market:'mrkt',collectionName:'Gift',modelName:model,backdropName:'Black',
   normalizedPrice:i===2?45:i===3?46:50,soldAt:new Date(now-h*3600000).toISOString()}));
 const deps={...args,scan:async()=>({catalogTotal:1,startedAt:new Date(now).toISOString(),collections:[
   {collection:'Gift',complete:true,combinations:[{...name,day:{count:2},week:{count:9},distinctWeek:9,discovery:{latest:now,low:45}}]}]}),
  variantReader:async (_,m)=>m===model&&!weak?{ok:true,complete:true,day:{count:2,q1:50},week:{count:9,q1:50},sales,valueSales:sales,historyDays:30}:
   {ok:true,complete:true,day:{count:0},week:{count:0}},
  marketReader:async()=>({ok:true,...name,rows:['tg','mrkt','onchain','portals'].map(market=>({market,floor:50,distinctNearFloor:2,listings:[]}))}),
  supplyReader:async()=>({})};
 while(queue.length)await processResearchStep(queue.shift(),deps);
 assert.equal(run.status,'insufficient');
 assert.equal(run.valuationVersion,VALUE_VERSION);
 assert.equal(run.selected.length,weak?0:1);
 assert.equal(saved.length,0);
 const view=()=>planView(args);
 const confirm=()=>startResearchApply({...args,confirmation:researchToken(run)});
 return {args,live,active:()=>active,run:()=>run,sent,queue,saved,view,confirm,pause:()=>{paused=true;}};
}
const confirmButton=v=>v.options?.reply_markup?.keyboard.flat().find(b=>b.text.startsWith('Подтвердить'))?.text;
test('one real addition out of 32 is confirmable, survives reordered IDs, and leaves 9 existing bids untouched',async()=>{
 const f=await setup();
 const msg=f.sent.at(-1),button=confirmButton(msg);
 assert.match(msg.text,/Новых ставок — 1.*без изменений — 9/);
 assert.match(button,/Подтвердить этот план/);
 f.live.reverse();
 assert.equal(confirmButton(await f.view()),button);
 assert.equal(f.queue.length,0);
 await handleCommand({update_id:3,message:{chat:{type:'private',id:42},from:{id:42},text:button}},
  {...f.args,applyResearch:confirmation=>startResearchApply({...f.args,confirmation})});
 assert.equal(f.active().rows.length,10);
 assert.equal(f.active().retained,9);
 assert.equal(f.active().status,'applying');
 const calls=[];
 const msgApply=f.queue.shift();
 const deps={...f.args,apply:async(slot,key,{portfolio,beforeWrite})=>{
  assert.equal(f.saved[0].status,'applying');
  const row=portfolio.find(r=>r.slot===slot);
  assert.equal(row.preserveExisting,false);
  const actual=f.live.find(s=>s._id===row.subscriptionId);
  assert.equal(actual.portalsAutobuy,false);
  await beforeWrite();calls.push(slot);
  Object.assign(actual,{portalsAutobuy:true,modelNames:[row.model],portalsAutobuyQuantity:1,portalsAutobuyMaxPrice:39,...venueFlags(row.venue)});
  return {slot,changed:true,price:39};
 }};
 await processResearchApply(msgApply,deps);
 await processResearchApply(msgApply,deps);
 assert.equal(calls.length,1);assert.equal(f.queue.length,0);
 assert.equal(f.active().rows.find(r=>r.slot===calls[0]).partialPrice,39);
 assert.match(await applyStatus(f.args),/Обработано новых ставок 1\/1/);
 assert.match(await f.confirm(),/уже применён/);
 assert.equal(confirmButton(await f.view()),undefined);
});
test('no repeat approval for matches, no candidates, or changed or expired research',async()=>{
 for(const existing of [true,false]){
  const f=await setup({existing,weak:!existing});
  const report=await f.view();
  assert.equal(confirmButton(report),undefined);assert.doesNotMatch(report.text,/confirmplan/);
  assert.match(report.text,existing?/Уже работают.*№2/:/Подходящих ставок нет/);
  assert.equal(f.saved.length,0);
 }
 for(const change of [f=>{f.live[10].numberPattern='7'},f=>{f.active().rows[0].ceiling=38;},f=>{f.run().selected[0].checkedAt-=86400005;},f=>f.pause()]){
  const f=await setup({scheduled:true});assert.ok(confirmButton(f.sent.at(-1)));
  change(f);assert.equal(confirmButton(await f.view()),undefined);
  await f.confirm();assert.equal(f.saved.length,0);assert.equal(f.queue.length,0);
 }
});
test('an addition rejected by live market verification stays disabled for future daily runs',async()=>{
 const f=await setup();await f.confirm();
 await processResearchApply(f.queue.shift(),{...f.args,apply:async slot=>({slot,changed:false,reason:'NO_VERIFIED_VENUE'})});
 assert.equal(f.active().status,'completed');
 assert.equal(f.active().rows.filter(r=>r.partialSkipped).length,1);
 assert.ok(f.active().rows.filter(r=>r.preserveExisting).every(r=>!r.partialSkipped));
});
test('a transient store failure recovers on read; a provider outage leaves evidence but no confirmation',async()=>{
 const f=await setup();
 const read=f.args.store.getResearchRun;
 let count=0;
 f.args.store.getResearchRun=async()=>{if(!count++)throw Error('offline');return read();};
 const first=await f.view();
 assert.ok(confirmButton(first));assert.equal(count,2);
 for(const fail of [async()=>{throw Error('no access')},async()=>({ok:false})]){
  for(const page of [undefined,0]){
   const view=await planView({...f.args,reader:fail,page});
   assert.match(view.text,/Gift \/ Other/);
   assert.match(view.text,/Подтверждение недоступно/);
   assert.doesNotMatch(view.text,/confirmplan/);
   assert.equal(confirmButton(view),undefined);
  }
 }
 assert.equal(f.saved.length,0);assert.equal(f.queue.length,0);
});
