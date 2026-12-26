import test from 'node:test';
import assert from 'node:assert/strict';
import {processResearchApply,startResearchApply} from './research-apply.js';
import {attachPartialPreview,confirmationText,previousKey,researchToken} from './research-confirmation.js';
import {venueFlags,VALUE_VERSION} from './value-policy.js';
import {processReserve,deferOrder,scheduleReserve} from './reserve-apply.js';
import {partialSlotSnapshot} from './partial-plan.js';
import {applyPortfolioSlot} from './portfolio.js';

const clone=x=>JSON.parse(JSON.stringify(x));
const noop=async()=>{};
function fixture(count=2){
 let now=Date.now(),paused=false;
 const live=Array.from({length:count},(_,i)=>({_id:String(i+1).padStart(24,'0'),collectionName:'Gift',
  modelNames:['M'+i],backdropNames:['Black'],portalsAutobuy:!i,portalsAutobuyQuantity:i?0:1,
  portalsAutobuyMaxPrice:38,...venueFlags(i?null:'mrkt')}));
 let plan={id:'old',status:'completed',rows:[{slot:1,collection:'Gift',model:'M0',backdrop:'Black',
  subscriptionId:live[0]._id,pricing:'value',venue:'mrkt',ceiling:40,minDay:2,minWeek:8}]};
 const bid=(model,cap)=>({collection:'Gift',model,backdrop:'Black',ceiling:cap,checkedAt:now,
  value:{day:2,week:8,watch:true,market:'mrkt',price:cap,buyFee:.03,sellFee:.02,transfer:0,delayHours:0}});
 const run={id:'new',scope:'Black',status:'insufficient',valuationVersion:VALUE_VERSION,
  fullCatalog:true,slotTarget:count,slots:clone(live),collectionCaps:{'Chill Flame':3},balance:130,
  limitSearch:true,startedAt:now,finishedAt:now,previousKey:previousKey(plan),
  selected:live.slice(1).map((_,i)=>bid('New'+i,40)),reserveTarget:10,
  reserves:Array.from({length:10},(_,i)=>bid('Spare'+i,i?39:45))};
 attachPartialPreview(run,plan);
 const queue=[],sent=[],saved=[],writes=[];
 const store={getResearchRun:async()=>clone(run),getActiveResearchPlan:async()=>clone(plan),
   saveActiveResearchPlan:async p=>{plan=clone(p);saved.push(plan);},isPaused:async()=>paused,
   acquireCatalogLease:async()=>1,releaseCatalogLease:noop,acquireBidLease:async()=>2,releaseBidLease:noop};
 const accountReader=async path=>({ok:true,data:path==='/user/subscriptions'?clone(live):{tonBalance:130,isAutobuyEnabled:true}});
 const args={store,key:'test',reader:accountReader,accountReader,send:async text=>sent.push(text),clock:()=>now,
   enqueue:async(_,m,o)=>queue.push({m,o}),apply:async(slot)=>({slot,changed:false,reason:'NO_VERIFIED_VENUE'})};
 const ok=async(slot,key,{portfolio,beforeWrite})=>{
  const row=portfolio.find(r=>r.slot===slot);
  const price=Math.min(row.ceiling,40);
  await beforeWrite({price,slots:clone(live)});
  assert.equal(plan.rows.find(r=>r.slot===slot).model,row.model);
  writes.push(row.model);
  Object.assign(live[slot-1],{collectionName:row.collection,modelNames:[row.model],backdropNames:[row.backdrop],
    portalsAutobuy:true,portalsAutobuyQuantity:1,portalsAutobuyMaxPrice:price,...venueFlags(row.venue)});
  return {changed:true,slot,price};
 };
 return {run,live,args,ok,queue,sent,saved,writes,get plan(){return plan;},get now(){return now;},
   pause:()=>{paused=true;},tick:minutes=>{now+=minutes*60000;},
   confirm:()=>startResearchApply({...args,confirmation:researchToken(run)}),
   next:async(apply=args.apply)=>{
    const {m}=queue.shift();
    await (m.kind==='research-apply'?processResearchApply:processReserve)(m,{...args,apply});
    return m;
   }};
}
test('only approval of the exact reserves authorizes substitutions, the live order is preserved',async()=>{
 const f=fixture(),initial=clone(f.live[0]),token=researchToken(f.run);
 const text=confirmationText(f.run);
 assert.match(text,/Запасные · 10\/10/);assert.match(text,/З10 · Gift \/ Spare9/);
 await startResearchApply(f.args);
 assert.equal(f.saved.length,0);
 f.run.reserves.reverse();
 await startResearchApply({...f.args,confirmation:token});assert.equal(f.saved.length,0);
 f.run.reserves.reverse();
 await f.confirm();await f.next();
 assert.equal(f.queue[0].m.kind,'reserve-check');
 assert.equal(f.plan.reservePolicy.pending.length,1);
 const msg=await f.next(f.ok);
 assert.equal(f.plan.rows[1].ceiling,40);
 assert.equal(f.plan.rows[1].partialPrice,40);
 assert.equal(f.plan.reservePolicy.pending.length,0);
 assert.equal(f.plan.reservePolicy.used[0],0);
 await processReserve(msg,{...f.args,apply:f.ok});
 assert.deepEqual(f.writes,['Spare0']);assert.deepEqual(f.live[0],initial);
});
test('temporary market failure leaves other slots running and retries reads at 5, 20 and 60 min',async()=>{
 const f=fixture(3),unavailable=async()=>{throw Error('TEMPORARY_MARKET_UNAVAILABLE');};
 await f.confirm();await f.next(unavailable);await f.next(f.ok);
 assert.deepEqual(f.writes,['New1']);
 for(const delay of [5,15,40]){
  assert.ok(Math.abs(f.queue[0].o.delaySeconds-delay*60)<=2);
  f.tick(delay+.01);await f.next(unavailable);
 }
 await f.next(f.ok);
 assert.deepEqual(f.writes,['New1','Spare0']);
});
test('never reuse a spare for another slot, and only consume it after an exact reread',async()=>{
 const f=fixture(3);await f.confirm();await f.next();await f.next();
 await f.next(f.ok);await f.next(f.ok);
 assert.deepEqual(f.writes,['Spare0','Spare1']);assert.equal(f.plan.rows[2].ceiling,39);
});
test('no backup after a manual edit, changed inventory, expired approval, pause or modified terms',async()=>{
 for(const mutate of [f=>{f.live[1].modelNames=['X'];},f=>f.live.push({_id:'new'}),f=>f.tick(1441),f=>f.pause(),
    f=>{f.plan.reservePolicy.terms.candidates[0].ceiling=999;},f=>{f.live[1].portalsAutobuy=true;}]){
  const f=fixture();await f.confirm();await f.next();mutate(f);await f.next(f.ok);
  assert.deepEqual(f.writes,[]);
 }
});
test('a failed verification after PUT never uses the next backup or repeats that order',async()=>{
 const f=fixture();await f.confirm();await f.next();
 const msg=await f.next(async(...args)=>{await f.ok(...args);throw Error('PORTFOLIO_WRITE_NOT_VERIFIED');});
 await processReserve(msg,{...f.args,apply:f.ok});
 assert.equal(f.queue.length,0);assert.equal(f.plan.reservePolicy.hold.slot,2);
 assert.deepEqual(f.writes,['Spare0']);
});
test('only a verified daily disable can consume a reserve for a retained order',async()=>{
 const f=fixture(1);await f.confirm();
 assert.equal(f.plan.status,'completed');assert.equal(f.queue.length,0);
 const row=f.plan.rows[0];
 assert.equal(deferOrder(f.plan,row,'INSUFFICIENT_EXACT_SALES',f.now),false);
 Object.assign(f.live[0],{portalsAutobuy:false,portalsAutobuyQuantity:0,...venueFlags(null)});
 row.partialSkipped=true;
 assert.equal(deferOrder(f.plan,row,'INSUFFICIENT_EXACT_SALES',f.now,partialSlotSnapshot(f.live[0])),true);
 await scheduleReserve(f.plan,f.args.enqueue,f.now);await f.next(f.ok);
 assert.deepEqual(f.writes,['Spare0']);
});
test('actual portfolio code checks held cash, reads back flags and never writes an approved higher reserve ceiling',async()=>{
 const f=fixture();await f.confirm();await f.next();
 const fetcher=async(url,o)=>{
  const path=new URL(url).pathname;
  const response=data=>({ok:true,status:200,json:async()=>clone(data)});
  if(o.method==='PUT'){
   const body=JSON.parse(o.body);
   assert.ok(body.portalsAutobuyMaxPrice<=40);
   assert.equal(f.plan.reservePolicy.pendingWrite.price,body.portalsAutobuyMaxPrice);
   Object.assign(f.live[1],body,{autobuyTonnel:true});f.writes.push(body.modelNames[0]);
   return response({});
  }
  if(path.endsWith('/user/subscriptions'))return response(f.live);
  if(path.endsWith('/user/me'))return response({tonBalance:100,isAutobuyEnabled:true});
  assert.fail('Unexpected request');
 };
 const valueSales=[1,3,28,30,39,50,59,61,72].map((h,i)=>({number:i+1,market:'mrkt',normalizedPrice:50,
    soldAt:new Date(f.now-h*3600000).toISOString(),collectionName:'Gift',modelName:'Spare0',backdropName:'Black'}));
 await f.next((slot,key,o)=>applyPortfolioSlot(slot,key,{...o,fetcher,pause:noop,
   variantReader:async()=>({ok:true,complete:true,day:{count:2,q1:50},week:{count:9,q1:50},historyDays:30,valueSales}),
   marketReader:async()=>({ok:true,collection:'Gift',model:'Spare0',backdrop:'Black',
    rows:['tg','mrkt','onchain','portals'].map(market=>({market,floor:50,distinctNearFloor:2}))})}));
 assert.deepEqual(f.writes,['Spare0']);assert.deepEqual(f.plan.reservePolicy.used,[0]);
});
