import test from 'node:test';
import assert from 'node:assert/strict';
import {processResearchApply,resumeVerifiedPlan,startResearchApply} from './research-apply.js';
import {attachPartialPreview,previousKey,researchToken} from './research-confirmation.js';
import {VALUE_VERSION,venueFlags} from './value-policy.js';
import {handleRecovery} from './recovery-command.js';

const clone=x=>JSON.parse(JSON.stringify(x));
const noop=async()=>{};
async function setup({count=26,legacy=true,price=40,index=0}={}){
 const now=Date.now();
 const live=Array.from({length:count+6},(_,i)=>{
  const active=!i||i>count;
  return {_id:'id'+String(i).padStart(3,'0'),collectionName:'Base',modelNames:['M'+i],backdropNames:['Black'],
   portalsAutobuy:active,portalsAutobuyQuantity:active?1:0,portalsAutobuyMaxPrice:21,
   ...venueFlags(active?'mrkt':null),autobuyTonnel:true};
 });
 let plan={id:'previous',status:'completed',rows:live.map((s,i)=>({
  slot:i+1,subscriptionId:s._id,collection:'Base',model:s.modelNames[0],backdrop:'Black',
  pricing:'competitive',ceiling:50,minWeek:8,minDay:2}))};
 const selected=Array.from({length:count},(_,i)=>({collection:'Gift',model:'New'+i,backdrop:'Black',
  ceiling:40,checkedAt:now,pricing:'value',value:{day:2,week:8,market:'mrkt',watch:true,
    price:40,buyFee:.03,sellFee:.02,transfer:0,delayHours:0}}));
 const run={id:'fresh',scope:'Black',fullCatalog:true,valuationVersion:VALUE_VERSION,limitSearch:true,
  startedAt:now,finishedAt:now,status:'insufficient',collectionCaps:{'Chill Flame':3},selected,
  slotTarget:live.length,slots:clone(live),previousKey:previousKey(plan)};
 attachPartialPreview(run,plan);
 const confirmation=researchToken(run),queue=[],saved=[],reads=[];
 const profile={tonBalance:100,isAutobuyEnabled:true};
 const store={acquireCatalogLease:async()=>1,releaseCatalogLease:noop,acquireBidLease:async()=>2,
  releaseBidLease:noop,getActiveResearchPlan:async()=>clone(plan),saveActiveResearchPlan:async p=>{plan=clone(p);saved.push(plan);},
  getResearchRun:async()=>clone(run),isPaused:async()=>false};
 const accountReader=async path=>{
  reads.push(path);
  if(path==='/user/subscriptions')return {ok:true,data:clone(live).reverse()};
  if(path==='/user/me')return {ok:true,data:clone(profile)};
  assert.fail('Unexpected provider request');
 };
 const args={store,key:'test',confirmation,accountReader,now,pause:noop,
  enqueue:async(_,m)=>queue.push(m),send:noop};
 await startResearchApply(args);
 const emulate=async(slot,key,{beforeWrite})=>{
  const r=plan.rows.find(r=>r.slot===slot);
  const s=live.find(s=>s._id===r.subscriptionId);
  await beforeWrite({price});
  Object.assign(s,{collectionName:r.collection,modelNames:[r.model],backdropNames:['Black'],
   portalsAutobuy:true,portalsAutobuyQuantity:1,portalsAutobuyMaxPrice:price,...venueFlags(r.venue)});
  if(plan.index===index)throw Error('PORTFOLIO_WRITE_NOT_VERIFIED');
  return {slot,changed:true,price};
 };
 while(queue.length)await processResearchApply(queue.shift(),{...args,apply:emulate});
 assert.equal(plan.status,'blocked');
 assert.equal(plan.inFlight,index);
 assert.equal(plan.inFlightPrice,price);
 if(legacy){delete plan.inFlightPrice;delete plan.approvalToken;}
 reads.length=0;saved.length=0;
 return {run,live,queue,saved,args,reads,profile,plan:()=>plan,
  resume:opts=>resumeVerifiedPlan({...args,...opts})};
}

test('legacy 6+26 plan resumes at the next ID after two exact reads without replaying the stalled PUT',async()=>{
 const f=await setup();
 assert.equal(f.plan().rows.filter(r=>r.preserveExisting&&r.partialFlags.autobuyTonnel===true).length,6);
 f.live[1].autobuyTonnel=true;
 const dry=await f.resume({dryRun:true,confirmation:undefined});
 assert.match(dry,/№2 подтверждён двумя чтениями API.*25 ставок/);
 assert.equal(f.saved.length,0);
 assert.equal(f.queue.length,0);
 assert.deepEqual(f.reads,['/user/subscriptions','/user/subscriptions','/user/me']);
 const old=clone(f.plan());
 assert.match(await f.resume(),/Продолжаю.*25/);
 assert.deepEqual(f.queue,[{kind:'research-apply',run:'fresh',index:1}]);
 assert.equal(f.plan().status,'applying');
 assert.equal(f.plan().inFlight,undefined);
 assert.equal(f.plan().failureCode,undefined);
 assert.equal(f.plan().rows[1].partialPrice,40);
 assert.deepEqual(f.plan().rows[1].partialFlags,venueFlags('mrkt'));
 assert.equal(f.plan().results[0].reconciled,true);
 assert.deepEqual(f.plan().rows.slice(2),old.rows.slice(2));
 await f.resume();
 assert.equal(f.saved.length,1);
 const writes=[];
 const deps={...f.args,apply:async(slot,key,{beforeWrite})=>{
  await beforeWrite({price:39});writes.push(slot);return {slot,price:39,changed:true};
 }};
 const duplicate={kind:'research-apply',run:'fresh',index:0};
 await processResearchApply(duplicate,deps);
 assert.equal(writes.length,0);
 while(f.queue.length)await processResearchApply(f.queue.shift(),deps);
 assert.deepEqual(writes,Array.from({length:25},(_,i)=>i+3));
 assert.equal(f.plan().status,'completed');
});

test('private owner check is read-only and unauthorized chats cannot resume',async()=>{
 const f=await setup({count:2});
 const sent=[];
 const ctx={...f.args,ownerId:'777',send:async message=>sent.push(message)};
 const input={update_id:50,message:{chat:{id:777,type:'private'},from:{id:777},text:'/checkrecovery'}};
 assert.equal(await handleRecovery(input,ctx),true);
 assert.ok(sent[0].includes('/continueplan '+f.args.confirmation));
 input.message.text='/continueplan '+f.args.confirmation;
 input.message.chat.type='group';
 assert.equal(await handleRecovery(input,ctx),false);
 input.message.chat.type='private';
 input.message.from.id=42;
 assert.equal(await handleRecovery(input,ctx),false);
 assert.equal(f.queue.length,0);
 assert.equal(f.saved.length,0);
});

test('a late checkpoint guard failure cannot advance a verified order',async()=>{
 const f=await setup({count:3});
 let calls=0;
 await f.resume({checkpointGuard:()=>++calls===1});
 assert.equal(calls,2);
 assert.equal(f.saved.length,0);
 assert.equal(f.queue.length,0);
});

test('pause immediately before saving progress, or any extra active venue, prevents resuming',async()=>{
 const f=await setup({count:2});
 let checks=0;
 f.args.store.isPaused=async()=>++checks===5;
 assert.match(await f.resume(),/паузе/);
 assert.equal(f.saved.length,0);
 assert.equal(f.queue.length,0);
 f.live[1].autobuyTonnel=true;
 f.live[1].autobuyTg=true;
 assert.match(await f.resume({dryRun:true}),/набор площадок/);
 assert.equal(f.saved.length,0);
 assert.equal(f.queue.length,0);
});

test('recover only the exact attempted amount, and complete the last step without new work',async()=>{
 const f=await setup({legacy:false,count:2,index:1,price:39});
 assert.equal(f.plan().inFlightPrice,39);
 f.live[2].portalsAutobuyMaxPrice=40;
 assert.match(await f.resume(),/цена/);
 assert.equal(f.queue.length,0);
 f.live[2].portalsAutobuyMaxPrice=39;
 assert.match(await f.resume(),/План завершён/);
 assert.equal(f.plan().rows[2].partialPrice,39);
 assert.equal(f.plan().inFlightPrice,undefined);
 assert.equal(f.plan().status,'completed');
 assert.equal(f.queue.length,0);
});

test('missing approval, stale or altered research, a different failure or a changed plan never restart work',async()=>{
 for(const change of [
  f=>{f.args.confirmation=undefined;},f=>{f.args.confirmation='0000000000000000';},
  f=>{f.plan().approvalToken='bad';},f=>{f.plan().failureCode='INTERRUPTED';},
  f=>{f.plan().failureStage='read';},f=>{f.plan().failedSlot=3;},f=>{f.plan().inFlight=1;},
  f=>{f.plan().partial=false;},f=>{f.plan().id='other';},f=>{f.plan().rows[2].ceiling++;},
  f=>{f.plan().rows[2].minDay=0;},f=>{f.plan().rows[2].venue='portals';},
  f=>{f.plan().additions.reverse();},f=>{f.run.selected[0].checkedAt-=86400001;},
  f=>{f.run.selected[0].value.paperOnly=true;},f=>{f.run.finishedAt-=86400001;},
  f=>{f.profile.isAutobuyEnabled=false;},f=>{f.profile.tonBalance=0;},
  f=>{f.args.store.isPaused=async()=>true;},f=>{f.args.store.acquireBidLease=async()=>null;},
  f=>{f.args.store.acquireCatalogLease=async()=>null;},
 ]){
  const f=await setup({count:3});change(f);
  await f.resume();
  assert.equal(f.saved.length,0,change.toString());
  assert.equal(f.queue.length,0);
 }
});

test('exact ID, Black, filters, activity, quantity, venue and all remaining slots must match twice',async()=>{
 for(const change of [
  f=>{f.live[1].portalsAutobuy=false;},f=>{f.live[1].portalsAutobuyQuantity=2;},
  f=>{f.live[1].collectionName='Other';},f=>{f.live[1].backdropNames=['Onyx Black'];},
  f=>{f.live[1].modelNames.push('Other');},f=>{f.live[1].symbolNames=['Other'];},
  f=>{f.live[1].numberPattern='7';},f=>{f.live[1].autobuyMrkt=false;},
  f=>{f.live[1].autobuyPortals=true;},f=>{f.live[1].portalsAutobuyMaxPrice=39;},
  f=>{f.live[0].portalsAutobuyMaxPrice=20;},f=>{f.live[2].portalsAutobuy=true;},
  f=>{f.live[3]._id='other';},f=>{f.live.pop();},
  f=>{f.args.store.isPaused=async()=>true;},f=>{f.args.accountReader=async()=>({ok:false});},
  f=>{f.plan().rows[2].ceiling++;},
 ]){
  const f=await setup({count:3});
  await f.resume({accountReader:(...args)=>f.args.accountReader(...args),pause:async()=>change(f)});
  assert.equal(f.saved.length,0,change.toString());
  assert.equal(f.queue.length,0);
 }
});
