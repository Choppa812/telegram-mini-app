import test from 'node:test';
import assert from 'node:assert/strict';
import {assignResearchSlots,processResearchApply} from './research-apply.js';
test('one temporary market failure can retry reads only, then stores an actionable reason',async()=>{
 const plan={id:'r',status:'applying',index:0,rows:[{slot:13}],results:[]},queued=[],reports=[];
 const deps={store:{acquireCatalogLease:async()=>'lease',releaseCatalogLease:async()=>{},getActiveResearchPlan:async()=>plan,isPaused:async()=>false,saveActiveResearchPlan:async()=>{}},
  enqueue:async(_,message)=>queued.push(message),send:async text=>reports.push(text),
  apply:async()=>{assert.equal(plan.inFlight,undefined);throw Error('EXACT_MARKET_UNAVAILABLE');}};
 await processResearchApply({run:'r',index:0},deps);
 assert.equal(plan.status,'applying');assert.equal(queued.length,1);assert.equal(reports.length,0);
 await processResearchApply(queued[0],deps);
 assert.equal(plan.status,'blocked');assert.equal(plan.failureCode,'EXACT_MARKET_UNAVAILABLE');
 assert.equal(queued.length,1);assert.match(reports[0],/№13.*нет полных данных площадок.*До записи/);
});
test('after the write boundary even a read-like error blocks retries and removes provider details',async()=>{
 const plan={id:'r',status:'applying',index:0,rows:[{slot:13}],results:[]},reports=[];
 let marked=false;
 const deps={store:{acquireCatalogLease:async()=>'lease',releaseCatalogLease:async()=>{},getActiveResearchPlan:async()=>plan,isPaused:async()=>false,
  saveActiveResearchPlan:async row=>{if(row.status==='applying'&&row.inFlight===0)marked=true;}},
  enqueue:async()=>assert.fail('write retry'),send:async text=>reports.push(text),
  apply:async(slot,key,{beforeWrite})=>{await beforeWrite();assert.ok(marked);throw Error('UPDATE_429_private_response');}};
 await processResearchApply({run:'r',index:0},deps);
 assert.equal(plan.status,'blocked');assert.equal(plan.failureStage,'write');
 assert.equal(plan.failureCode,'UPDATE_429');assert.match(reports[0],/ответ API 429/);
 assert.doesNotMatch(JSON.stringify({reports,plan}),/private_response/);
});
test('full assignments preserve exact matches, bind stable subscription IDs and capture replacement states',()=>{
 const selected=Array.from({length:28},(_,i)=>({collection:'Gift '+i,model:'Model',backdrop:'Black',ceiling:10}));
 const slots=Array.from({length:28},(_,i)=>({_id:String(i),collectionName:'Old '+i,modelNames:['Old model'],backdropNames:['Black'],portalsAutobuy:i===0,portalsAutobuyQuantity:i===0?1:0,portalsAutobuyMaxPrice:12}));
 Object.assign(slots[5],{collectionName:'Gift 0',modelNames:['Model'],backdropNames:['Black']});
 const rows=assignResearchSlots(selected,slots);
 assert.equal(rows.find(r=>r.collection==='Gift 0').subscriptionId,'5');
 assert.equal(new Set(rows.map(r=>r.subscriptionId)).size,28);
 assert.equal(rows.find(r=>r.subscriptionId==='0').replaces.portalsAutobuy,true);
 assert.throws(()=>assignResearchSlots(selected.slice(1),slots),/FULL_PLAN_REQUIRED/);
});
test('paused application makes no financial writes and retains its checkpoint',async()=>{
 let writes=0;
 const plan={id:'r',status:'applying',index:3};
 await processResearchApply({run:'r',index:3},{store:{acquireCatalogLease:async()=>'lease',releaseCatalogLease:async()=>{},getActiveResearchPlan:async()=>plan,isPaused:async()=>true},apply:async()=>{writes++;}});
 assert.equal(writes,0);assert.equal(plan.index,3);
});
test('a 32-slot plan fills each added empty slot and keeps exact assignments after reordering',()=>{
 const selected=Array.from({length:32},(_,i)=>({collection:'Gift '+i,model:'Model',backdrop:'Black',ceiling:10}));
 const original=Array.from({length:28},(_,i)=>({_id:String(i),collectionName:'Gift '+i,modelNames:['Model'],backdropNames:['Black'],portalsAutobuy:i<20}));
 const extra=Array.from({length:4},(_,i)=>({_id:'extra'+i,portalsAutobuy:false}));
 const slots=[...extra,...original];
 const map=state=>new Map(assignResearchSlots(selected,state).map(row=>[row.subscriptionId,row.collection]));
 const first=map(slots);
 assert.equal(first.size,32);
 assert.equal(first.get('0'),'Gift 0');
 assert.equal(first.get('extra0'),'Gift 28');
 assert.equal(first.get('extra3'),'Gift 31');
 assert.deepEqual(first,map([...slots].reverse()));
});
test('colored slot 7 is assigned a Black replacement before other unused slots',()=>{
 const selected=Array.from({length:28},(_,i)=>({collection:'Gift '+i,model:'Model',backdrop:'Black',ceiling:10}));
 const slots=Array.from({length:28},(_,i)=>({_id:String(i),collectionName:'Old '+i,modelNames:['Old'],backdropNames:['Black'],portalsAutobuy:false}));
 Object.assign(slots[6],{collectionName:'Trapped Heart',modelNames:['Heartworm'],backdropNames:['Desert Sand'],portalsAutobuy:true,portalsAutobuyQuantity:1,portalsAutobuyMaxPrice:14.95});
 const rows=assignResearchSlots(selected,slots);
 assert.equal(rows.find(r=>r.slot===7).collection,'Gift 0');
 assert.equal(rows.find(r=>r.slot===7).backdrop,'Black');
});


test('activation refuses the superseded plan with more than three Chill Flame slots',()=>{
 const selected=Array.from({length:28},(_,i)=>({collection:i<4?'Chill Flame':'Gift '+i,model:'Model '+i,backdrop:'Black',ceiling:10}));
 const slots=Array.from({length:28},(_,i)=>({_id:String(i)}));
 assert.throws(()=>assignResearchSlots(selected,slots),/COLLECTION_LIMIT/);
});

test('an unverified attempt is blocked rather than re-arming the order on queue retry',async()=>{
 const plan={id:'r',status:'applying',index:0,rows:[{slot:7}],results:[]};let attempts=0,reports=0;
 const deps={store:{acquireCatalogLease:async()=>'lease',releaseCatalogLease:async()=>{},getActiveResearchPlan:async()=>plan,isPaused:async()=>false,saveActiveResearchPlan:async()=>{}},send:async()=>{reports++;},enqueue:async()=>{throw Error('must not enqueue');},apply:async()=>{attempts++;throw Error('PORTFOLIO_WRITE_NOT_VERIFIED');}};
 await processResearchApply({run:'r',index:0},deps);
 await processResearchApply({run:'r',index:0},deps);
 assert.equal(attempts,1);assert.equal(reports,1);assert.equal(plan.status,'blocked');assert.equal(plan.failedSlot,7);
});

test('an interrupted in-flight operation is never executed a second time',async()=>{
 const plan={id:'r',status:'applying',index:0,inFlight:0,rows:[{slot:7}],results:[]};let attempts=0;
 await processResearchApply({run:'r',index:0},{store:{acquireCatalogLease:async()=>'lease',releaseCatalogLease:async()=>{},getActiveResearchPlan:async()=>plan,isPaused:async()=>false,saveActiveResearchPlan:async()=>{}},send:async()=>{},apply:async()=>{attempts++;}});
 assert.equal(attempts,0);assert.equal(plan.status,'blocked');
});

test('filling missing slots never rewrites preserved active orders',async()=>{
 const plan={id:'r',status:'applying',index:0,rows:Array.from({length:28},(_,i)=>({slot:i+1,preserveExisting:true,ceiling:10})),results:[]};let calls=0;
 await processResearchApply({run:'r',index:0},{store:{acquireCatalogLease:async()=>'lease',releaseCatalogLease:async()=>{},getActiveResearchPlan:async()=>plan,isPaused:async()=>false,saveActiveResearchPlan:async()=>{}},send:async()=>{},enqueue:async()=>{},apply:async()=>{calls++;}});
 assert.equal(calls,0);assert.equal(plan.index,1);assert.equal(plan.results[0].reason,'PRESERVED_EXISTING');
});
