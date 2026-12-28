import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewContext,reviewOnce} from './refill.js';
const at=Date.parse('2026-12-28T05:01:00Z');
const day='2026-12-28';
function mock(){
 const reports=new Map(),queue=[];
 const plan={status:'completed',partial:true};
 const store={allMarkets:true,marketBased:true,isPaused:async()=>false,isAutopilotEnabled:async()=>true,
  getResearchRun:async()=>null,getActiveResearchPlan:async()=>plan,
  getDayReport:async key=>reports.get(key),saveDayReport:async(key,data)=>reports.set(key,data)};
 return {store,key:'mock',plan,queue,enqueue:async(t,m,o)=>queue.push({t,m,o})};
}
test('supplementary scheduled review shares safety guards and never consumes the regular check',async()=>{
 const ctx=mock();
 await reviewOnce(ctx,at,async deps=>{
  assert.equal(deps.store.isPaused,ctx.store.isPaused);
  await deps.store.saveDayReport(day,{status:'completed'});
  await deps.enqueue('catalog-scan',{kind:'research'},{idempotencyKey:'test'});
  await deps.enqueue('catalog-scan',{kind:'research-apply'},{idempotencyKey:'write'});
 });
 const [analysis,write]=ctx.queue;
 assert.ok(analysis.m.reviewTag);
 assert.equal(write.m.reviewTag,undefined);
 assert.equal((await reviewContext(ctx,analysis.m,at).store.getDayReport(day)).status,'completed');
 assert.equal(await ctx.store.getDayReport(day),undefined);
 assert.equal((await reviewOnce(ctx,at,assert.fail)).status,'already_completed');
 assert.equal(reviewContext(ctx,analysis.m,at+86400000),null);
 assert.equal(reviewContext(ctx,{...write.m,reviewTag:analysis.m.reviewTag},at),null);
});
test('extra run expires and respects pause, manual mode and in-flight work',async()=>{
 for(const change of [c=>c.store.isPaused=async()=>true,c=>c.store.isAutopilotEnabled=async()=>false,
  c=>c.plan.status='applying',c=>c.store.allMarkets=false,c=>c.plan.rows=[{pendingMarketPrice:22}],
  c=>c.plan.reservePolicy={hold:{}},c=>c.store.getResearchRun=async()=>({status:'running'})]){
  const c=mock();change(c);
  await reviewOnce(c,at,assert.fail);
 }
 for(const time of [at-3600000,at+3600000,at+86400000])
  assert.equal((await reviewOnce(mock(),time,assert.fail)).status,'outside_window');
});
