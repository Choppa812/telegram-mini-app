import test from 'node:test';
import assert from 'node:assert/strict';
import {weeklyLimit,provenDemand} from './weekly-pricing.js';
import {beginLearning,observeQuote,includeDue,completeLearning,feedbackFor} from './learning.js';
import {freeForAutomatic,publishAutomatic,stopPendingAuto} from './automatic.js';
import {startResearch,processResearchStep} from './portfolio-research.js';
import {processResearchApply,startResearchApply} from './research-apply.js';
import {applyPortfolioSlot} from './portfolio.js';
import {venueFlags} from './value-policy.js';
import {limitEvidence} from './limit-discovery.js';
import {dailyResearch} from './daily-research.js';
import {mayConfirm,researchToken} from './research-confirmation.js';
import {processReserve,reservePolicy,deferOrder,scheduleReserve} from './reserve-apply.js';
import {menuKeyboard} from './bot-menu.js';

const clone=x=>JSON.parse(JSON.stringify(x));
const H=3600000,DAY=24*H,noop=async()=>{};
const target={collection:'Card',model:'Ace',backdrop:'Black'};
const sale=(h,i,v,at=Date.now(),market='mrkt')=>({...target,market,number:100+i,soldAt:new Date(at-h*H).toISOString(),normalizedPrice:v});
function history(at,prices=[50,50,45,50,50,50,50,50,50]){
 return {ok:true,complete:true,historyDays:30,week:{count:prices.length,q1:50},day:{count:2,q1:50},
  valueSales:prices.map((p,i)=>sale([1,4,26,34,55,64,76,80,113][i],i,p,at))};
}
function market(at,floor=50){
 return {ok:true,...target,rows:['tg','mrkt','onchain','portals'].map(market=>{
  const listings=market==='mrkt'?[{price:floor,number:1},{price:floor+1,number:2}]:[];
  return {market,count:listings.length,floor:listings[0]?.price??null,observedAt:at,listings,distinctNearFloor:listings.length};
 })};
}
test('8, 10 and 15 percent minimum discounts use actual weekly dispersion, not a 5 TON rule',()=>{
 const at=Date.now();
 for(const [prices,expected,discount] of [[undefined,46,.08],[[50,50,45,50,50],45,.10],[[40,20,60],25.5,.15]]){
  const r=weeklyLimit(target,history(at,prices),market(at),at);
  assert.equal(r.cap,expected);assert.equal(r.discount,discount);
 }
 const cross=market(at);
 Object.assign(cross.rows[2],{count:1,floor:40});
 assert.equal(weeklyLimit(target,history(at),cross,at).cap,36.8);
 assert.ok(weeklyLimit(target,history(at),market(at-121000),at).error);
 assert.ok(weeklyLimit({...target,backdrop:'Onyx Black'},history(at),market(at),at).error);
});
test('a cheap trade needs independent subsequent demand at the proposed exit on the same marketplace',()=>{
 const now=Date.now(),rule=weeklyLimit(target,history(now),market(now),now);
 const v={market:'mrkt',exit:49.99,net:1.6,sellFee:.02,buyFee:.03,delayHours:0,transfer:0};
 assert.ok(provenDemand(rule,v,46,now));
 for(const bad of [{exit:54},{market:'portals'},{paperOnly:true},{delayHours:60},{sellFee:.12}]){
  assert.equal(provenDemand(rule,{...v,...bad},46,now),false);
 }
 assert.equal(provenDemand(rule,v,44,now),false);
 assert.equal(provenDemand(rule,v,46.01,now),false);
 assert.equal(provenDemand({...rule,sales:rule.sales.slice(0,7)},v,46,now),false);
});
test('learning uses future events only, distinct instances and complete windows, independent from real P&L',async()=>{
 const at=Date.now()-5*DAY;
 const candidate={...target,checkedAt:at-1000,ceiling:46,value:{market:'mrkt',exit:50,delayHours:0}};
 let memo=null;
 const store={getLearning:async()=>structuredClone(memo),saveLearning:async x=>{memo=clone(x);return 1;},getTrades:async()=>[],isPaused:async()=>false};
 const old={qualified:[candidate],startedAt:at};await beginLearning(old,store);await completeLearning(old,store,at);
 assert.equal(memo.pending.length,1);assert.equal(memo.observed.length,0);
 const newRun={qualified:[],candidates:[],startedAt:at+5*DAY};
 await beginLearning(newRun,store);includeDue(newRun);
 assert.equal(newRun.candidates[0].studyOnly,true);
 const h={ok:true,complete:true,historyDays:7,valueSales:[sale(1,1,39,at),sale(-4,1,45,at),sale(-28,2,51,at),sale(-42,2,52,at),sale(-57,3,53,at,'portals')]};
 observeQuote(newRun,target,{...h,complete:false},at+5*DAY);assert.equal(newRun.study.scored.length,0);
 observeQuote(newRun,target,h,at+5*DAY);
 assert.equal(newRun.study.scored[0].result,'slow');
 h.valueSales.push(sale(-48,4,50,at));
 newRun.study.scored=[];
 observeQuote(newRun,target,h,at+5*DAY);await completeLearning(newRun,store,at+5*DAY);
 assert.equal(memo.observed[0].result,'supported');assert.equal(memo.pending.length,0);
 assert.equal(memo.closed,0);assert.equal(feedbackFor(memo.observed[0],memo.observed,[],at+5*DAY).score,0);
 const samples=[0,5,10].map(i=>({...memo.observed[0],at:at-i*DAY}));
 assert.ok(feedbackFor(samples[0],samples,[],at+5*DAY).score>0);
 assert.ok(feedbackFor(samples[0],samples.map(r=>({...r,result:'slow'})),[],at+5*DAY).score<0);
});
async function fixture(manual=false,prices,allMarkets=false,balance=100){
 const at=Date.now(),day=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Moscow'}).format(at);
 let run=null,plan={id:'old',status:'completed',rows:[]},memo=null;
 const live=[{_id:'a'.repeat(24),portalsAutobuy:false,portalsAutobuyQuantity:0,...venueFlags(null)}];
 const queue=[],sent=[],writes=[];
 const switcher={enabled:true,paused:false};
 const store={allMarkets,isPaused:async()=>switcher.paused,isAutopilotEnabled:async()=>switcher.enabled,
  getActiveResearchPlan:async()=>clone(plan),saveActiveResearchPlan:async p=>{plan=clone(p);},
  getResearchRun:async()=>clone(run),saveResearchRun:async r=>{run=clone(r);},
  acquireCatalogLease:async()=>1,releaseCatalogLease:noop,acquireBidLease:async()=>2,releaseBidLease:noop,
  getDayReport:async()=>({status:'completed'}),getLearning:async()=>memo,saveLearning:async row=>{memo=clone(row);return 1;},getTrades:async()=>[]};
 const account={isAutobuyEnabled:true,tonBalance:balance};
 const accountReader=async path=>({ok:true,data:path==='/user/me'?clone(account):clone(live)});
 const fetcher=async(url,o)=>{
  if(o.method==='PUT'){
   assert.equal(plan.inFlight,0);
   const body=JSON.parse(o.body);writes.push(body);Object.assign(live[0],body);
   return {ok:true,status:200,json:async()=>({})};
  }
  return {ok:true,status:200,json:async()=>(await accountReader(url.pathname?.endsWith('/user/me')||String(url).endsWith('/user/me')?'/user/me':'slots')).data};
 };
 const h=history(at,prices);
 const deps={store,accountReader,key:'mock',enqueue:async(_,m)=>queue.push(m),send:async m=>sent.push(m),
  scan:async()=>({catalogTotal:1,startedAt:new Date().toISOString(),collections:[{complete:true,collection:'Card',
   combinations:[{...target,week:h.week,day:h.day,distinctWeek:9,limitEvidence:limitEvidence(target,h.valueSales,at,allMarkets)}]}]}),
  variantReader:async()=>clone(h),marketReader:async()=>market(Date.now()),supplyReader:async()=>({})};
 deps.apply=(slot,key,options)=>applyPortfolioSlot(slot,key,{...options,fetcher,marketReader:deps.marketReader,variantReader:deps.variantReader,pause:noop});
 await startResearch({...deps,all:true,scheduledDay:manual?undefined:day});
 while(queue[0]?.kind==='research')await processResearchStep(queue.shift(),deps);
 return {get plan(){return plan;},get run(){return run;},queue,deps,writes,sent,live,switcher,account};
}
test('joint pricing survives a full scan, publication, readback and retries as one all-market order',async()=>{
 const f=await fixture(false,Array(9).fill(50),true);
 assert.equal(f.plan.allMarkets,true,JSON.stringify(f.sent));
 assert.equal(f.plan.rows[0].venue,'all4');
 assert.equal(f.plan.reservePolicy.terms.allMarkets,true);
 const m=f.queue.shift();
 await processResearchApply(m,f.deps);
 await processResearchApply(m,f.deps);
 assert.equal(f.writes.length,1);
 assert.equal(f.plan.status,'completed');
 for(const [k,v] of Object.entries(venueFlags('all4')))assert.equal(f.writes[0][k],v);
 assert.equal(f.writes[0].portalsAutobuyQuantity,1);
 assert.equal(f.writes[0].portalsAutobuyMaxPrice,46);
 assert.equal(f.run.lesson.tracked,1);
 assert.equal(f.plan.rows[0].partialPrice,46);
 assert.deepEqual(f.plan.rows[0].partialFlags,venueFlags('all4'));
 const g=await fixture(false,undefined,true);
 g.deps.marketReader=async()=>{const m=market(Date.now());m.rows[2].error='HTTP_503';m.ok=false;return m;};
 await processResearchApply(g.queue.shift(),g.deps);
 assert.deepEqual(g.writes,[]);
});
test('all four markets accept the delivered cap at exact balance without charging a second fee',async()=>{
 const f=await fixture(false,Array(9).fill(50),true,46);
 assert.equal(f.plan.status,'applying');
 assert.equal(f.plan.rows[0].allIn,true);
 await processResearchApply(f.queue.shift(),f.deps);
 assert.equal(f.writes.length,1);
 assert.equal(f.writes[0].portalsAutobuyMaxPrice,46);
 assert.equal(f.writes[0].autobuyOnchain,true);
 const g=await fixture(false,Array(9).fill(50),true,46);
 g.account.tonBalance=30;
 await processResearchApply(g.queue.shift(),g.deps);
 assert.equal(g.writes.length,0);
});
test('manual scan in auto mode evaluates the same policy with no publishing, no order and no confirmation',async()=>{
 const f=await fixture(true);
 assert.equal(f.plan.id,'old');assert.equal(f.run.previewOnly,true);
 assert.equal(f.queue.length,0);assert.equal(f.writes.length,0);
 assert.equal(f.run.lesson.tracked,1);assert.equal(mayConfirm(f.run),false);
 assert.equal(f.sent.length,1);assert.match(f.sent[0],/46.00 → ~49.99 TON/);
 assert.match(await publishAutomatic({...f.run,scheduledDay:new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Moscow'}).format(new Date())},f.deps),/Неполные/);
});
test('daily scheduled scan publishes a verified proposal once, rechecks price, writes and reads back once',async()=>{
 const f=await fixture();
 assert.equal(f.run.automatic,true);
 assert.equal(f.plan.status,'applying',JSON.stringify({error:f.run.partialPreview?.error,rejected:f.run.rejected,screened:f.run.screened,sent:f.sent}));
 assert.equal(mayConfirm(f.run),false);assert.equal(f.writes.length,0);
 assert.match(await startResearchApply({...f.deps,confirmation:researchToken(f.run)}),/автоматический/);
 const m=f.queue.shift();
 await processResearchApply(m,f.deps);await processResearchApply(m,f.deps);
 assert.equal(f.writes.length,1,JSON.stringify({results:f.plan.results,error:f.plan.failureCode,report:f.sent}));
 assert.equal(f.writes[0].portalsAutobuyMaxPrice,46);
 assert.equal(f.plan.status,'completed');assert.equal(f.plan.rows[0].partialPrice,46);
 assert.equal(f.sent.length,1);assert.match(f.sent[0],/49.99/);
});
test('a pause, opt-out, manual edit, changed collection count or unaffordable order prevents automatic activation',async()=>{
 for(const change of [f=>f.switcher.paused=true,f=>f.switcher.enabled=false,f=>f.live[0].portalsAutobuy=true,
   f=>f.account.tonBalance=15,f=>f.live.push(...[1,2,3].map(i=>({_id:'other'+i,collectionName:'Card',modelNames:['X'+i],portalsAutobuy:true})))]){
  const f=await fixture();change(f);
  await processResearchApply(f.queue.shift(),f.deps);
  assert.equal(f.writes.length,0);
 }
});
test('no automatic restoration of a manual stop or filled slot, pending reserves postpone discovery',async()=>{
 const off={_id:'s',collectionName:'Gift',modelNames:['Ace'],backdropNames:['Black'],portalsAutobuy:false,portalsAutobuyQuantity:0,...venueFlags(null)};
 assert.deepEqual(freeForAutomatic([off],{rows:[{subscriptionId:'s'}]}),[]);
 const pending={status:'completed',reservePolicy:{terms:{expiresAt:Date.now()+10000},pending:[{}]}};
 const queue=[];
 const d=await dailyResearch({key:'mock',store:{isPaused:async()=>false,getActiveResearchPlan:async()=>pending,getDayReport:async()=>({status:'completed'})},
   enqueue:async(_,m)=>queue.push(m),start:async()=>assert.fail()});
 assert.equal(d.status,'waiting_for_orders');assert.equal(queue.length,1);
 assert.doesNotMatch(JSON.stringify(menuKeyboard()),/Виртуальн/);
});
test('switching to manual mode cancels only unsubmitted work and never places an order on re-enable',async()=>{
 const f=await fixture();f.switcher.enabled=false;
 await stopPendingAuto(f.deps.store);
 f.switcher.enabled=true;
 await processResearchApply(f.queue.shift(),f.deps);
 assert.equal(f.plan.status,'completed');
 assert.equal(f.plan.rows[0].partialSkipped,true);
 assert.equal(f.writes.length,0);
});
test('an automatic plan cannot be published with stale, invalid or hypothetical inputs',async()=>{
 const f=await fixture();
 for(const bad of [{studyError:true},{automatic:false},{maxPerCollection:5},{scheduledDay:'2010-01-01'},{coverage:[{complete:false}]},{weekly:false}]){
  assert.match(await publishAutomatic({...f.run,...bad},f.deps),/Неполные/);
 }
});
test('no prior low bid is required end to end, including a persisted eleventh replacement',async()=>{
 const f=await fixture(false,Array(9).fill(50));
 assert.equal(f.run.qualified[0].value.entries,0);
 assert.equal(f.plan.rows[0].proofKind,'liquid');
 const plan=f.plan,r=plan.rows[0];
 const alternatives=Array.from({length:11},(_,i)=>({...r,model:'Reserve '+i}));
 plan.reservePolicy=reservePolicy(f.run,{reserves:alternatives.slice(0,10),alternates:alternatives.slice(10)},'weekly-v1');
 assert.equal(deferOrder(plan,r,'BALANCE_INSUFFICIENT_FOR_SINGLE_PURCHASE',Date.now()),true);
 r.partialSkipped=true;
 plan.status='completed';f.queue.length=0;
 await f.deps.store.saveActiveResearchPlan(plan);
 await scheduleReserve(plan,f.deps.enqueue);
 let calls=0;
 while(f.queue.length){
  await processReserve(f.queue.shift(),{...f.deps,reader:f.deps.accountReader,apply:async(_,key,{portfolio})=>{
   assert.equal(portfolio[0].model,'Reserve '+calls++);
   return {changed:false,reason:'NO_VERIFIED_VENUE'};
  }});
 }
 assert.equal(calls,11);assert.deepEqual(f.plan.reservePolicy.pending,[]);
 assert.equal(f.writes.length,0);
});
test('a different reserve model gets its own cap and waits for fresh market proof',async()=>{
 const f=await fixture(),plan=f.plan;
 const r=plan.rows[0];r.ceiling=28;r.partialSkipped=true;
 const spare={...r,model:'Reserve',ceiling:55,expectedExit:62};
 delete spare.partialSkipped;
 plan.reservePolicy=reservePolicy(f.run,{reserves:[spare]},'weekly-v1');
 assert.equal(deferOrder(plan,r,'NO_VERIFIED_VENUE',Date.now()),true);
 plan.status='completed';f.queue.length=0;
 await scheduleReserve(plan,f.deps.enqueue);
 let checked=false;
 await processReserve(f.queue.shift(),{...f.deps,reader:f.deps.accountReader,apply:async(_,key,{portfolio})=>{
  assert.equal(portfolio[0].ceiling,55);assert.equal(portfolio[0].automatic,true);checked=true;
  return {changed:false,reason:'NO_VERIFIED_VENUE'};
 }});
 assert.equal(checked,true);assert.equal(f.writes.length,0);
});
test('a full-balance bid must still cover the fee, and no refresh can activate a fourth model',async()=>{
 const f=await fixture();
 f.account.tonBalance=47.38;
 await processResearchApply(f.queue.shift(),f.deps);
 assert.equal(f.writes.length,1);
 const g=await fixture();
 g.live.push(...[1,2,3].map(i=>({_id:'other'+i,collectionName:'Card',modelNames:['X'+i],portalsAutobuy:true})));
 await assert.rejects(g.deps.apply(1,g.deps.key,{portfolio:g.plan.rows,allowManualActivation:true,allowApprovedReplacement:true,beforeWrite:noop}),/SLOT_CHANGED/);
 assert.equal(g.writes.length,0);
});
