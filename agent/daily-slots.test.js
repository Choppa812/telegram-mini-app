import test from 'node:test';
import assert from 'node:assert/strict';
import {checkDailySlots} from './daily-slots.js';

function setup(){
  const rows=Array.from({length:32},(_,i)=>({slot:i+1,collection:'Gift',model:String(i),backdrop:'Black',ceiling:12}));
  const state={paused:false,done:false};
  const queue=[],calls=[],sent=[];
  const store={
    isPaused:async()=>state.paused,acquireBidLease:async()=>'bid',releaseBidLease:async()=>{},
    claimDay:async()=>state.done?null:'day',releaseDay:async()=>{},finishDay:async()=>{state.done=true;},
    getActiveResearchPlan:async()=>state.plan??({id:'approved',status:'completed',rows}),
    getDailySlots:async()=>structuredClone(state.slots),saveDailySlots:async(_,x)=>{state.slots=structuredClone(x);},
    getDayReport:async()=>state.result,saveDayReport:async(_,x)=>{state.result=x;},saveReport:async x=>{state.report=x;},
  };
  const run=(message,apply)=>checkDailySlots({message,store,now:new Date('2026-12-07T17:00:00Z'),key:'test',
    enqueue:async(_,m)=>queue.push(m),send:async text=>sent.push(text),
    apply:apply??(async(_,o)=>{
      assert.equal(o.portfolio.length,1);await o.beforeWrite();calls.push(o.portfolio[0].slot);
      return {checked:1,changed:1,skipped:0,details:['verified']};
    })});
  return {run,state,queue,calls,sent,rows};
}

test('a blocked partial plan allows only previously verified rows through daily checks',async()=>{
  const f=setup();
  for(const row of f.rows)Object.assign(row,{subscriptionId:'s'+row.slot,partial:true,partialPrice:10,
    partialFlags:{autobuyPortals:true,autobuyTg:false,autobuyMrkt:false},preserveExisting:row.slot<=6});
  f.state.plan={id:'approved',status:'blocked',partial:true,rows:f.rows,failedSlot:8,
    results:[{slot:7,changed:true},{slot:8,changed:true},{slot:9,changed:false}]};
  await f.run(undefined,async()=>assert.fail('first delivery only schedules'));
  while(f.queue.length)await f.run(f.queue.shift(),async(_,o)=>{
    f.calls.push(o.portfolio[0].slot);
    return {checked:1,changed:0,skipped:0,details:[]};
  });
  assert.deepEqual(f.calls,[1,2,3,4,5,6,7]);
  assert.equal(f.state.result.checked,7);
});

test('32 slots finish in separate deliveries and repeated or paused deliveries never repeat a write',async()=>{
  const f=setup();
  await f.run();const first=f.queue.shift();
  f.state.paused=true;await f.run(first);assert.equal(f.calls.length,0);
  f.state.paused=false;await f.run(first);await f.run(first);
  while(f.queue.length)await f.run(f.queue.shift());
  assert.deepEqual(f.calls,f.rows.map(r=>r.slot));assert.equal(f.state.result.changed,32);
  assert.equal(f.sent.length,1);
});

test('after an interrupted write the next delivery records the uncertainty without rearming the slot',async()=>{
  const f=setup();await f.run();const first=f.queue.shift();
  const result=await f.run(first,async(_,o)=>{await o.beforeWrite();throw Error('PORTFOLIO_WRITE_NOT_VERIFIED');});
  assert.equal(result.retryable,true);
  await f.run(first);while(f.queue.length)await f.run(f.queue.shift());
  assert.equal(f.calls.includes(1),false);assert.equal(f.state.result.skipped,1);
  assert.match(f.sent[0],/неподтверждённые записи в \/positions: 1/);
});
