import test from 'node:test';
import assert from 'node:assert/strict';
import {checkDailySlots} from './daily-slots.js';
import {applyPortfolio} from './portfolio.js';
import {venueFlags,matchesVenue} from './value-policy.js';
import {matchesPlan} from './apply-status.js';
import {limitEvidence,limitCandidates} from './limit-discovery.js';
import {readCrossMarket} from './cross.js';
import {observeQuote} from './learning.js';
const noop=async()=>{};
const t={collection:'Card',model:'Ace',backdrop:'Black'};
const sources=['tg','portals','mrkt','onchain'];
const historyAt=(now,ages=[1,25,48,70])=>ages.map((h,i)=>({
 number:i+1,soldAt:new Date(now-h*3600000).toISOString(),market:sources[i%4],normalizedPrice:50
}));

test('catalog and feedback can find recurring demand split across four sources',()=>{
 const now=Date.now();
 const items=historyAt(now);
 const evidence=limitEvidence(t,items,now,true);
 assert.equal(evidence.length,1);
 assert.equal(evidence[0].week,4);
 assert.equal(evidence[0].median,50);
 const row={...t,complete:true,combinations:[{...t,limitEvidence:evidence}]};
 assert.equal(limitCandidates(row,100,now,{},true).length,1);
 assert.equal(limitCandidates(row,100,now,{mrkt:{blocked:true}},true).length,0);
 assert.equal(limitCandidates(row,100,now,{},false).length,0);
 const run={study:{due:[{...t,marketBased:true,market:'all4',exit:49,at:now-96*3600000}],scored:[]}};
 observeQuote(run,t,{ok:true,complete:true,historyDays:7,valueSales:items},now);
 assert.equal(run.study.scored[0].result,'supported');
});

test('one application per controlled slot in a 32-slot account; readbacks include all markets, previous quotes and manual rows stay guarded',async()=>{
 const live=Array.from({length:32},(_,i)=>({
  _id:String(i+1).padStart(24,'0'),collectionName:'Gift '+Math.floor(i/3),
  modelNames:['Model '+i],backdropNames:['Black'],portalsAutobuy:true,
  portalsAutobuyMaxPrice:40,portalsAutobuyQuantity:1,
  ...venueFlags([0,29].includes(i)?'all4':'all'),autobuyTonnel:true,autobuyOnchain:[0,29].includes(i)
 }));
 const manual=structuredClone([live[0],live[29]]);
 let plan={id:'before',status:'completed',partial:true,automatic:true,rows:live.flatMap((s,i)=>{
  if(i===0||i===29)return [];
  const venue='all';
  return [{slot:i+1,subscriptionId:s._id,collection:s.collectionName,model:s.modelNames[0],backdrop:'Black',
   venue,partialFlags:venueFlags(venue),partial:true,pricing:'value',partialPrice:40,ceiling:40,
   automatic:i%2===0,weekly:true,preserveExisting:i%2!==0}];
 })};
 const jobs=[],writes=new Set(),sent=[];
 let state;
 const store={marketBased:true,allMarkets:true,isPaused:async()=>false,isAutopilotEnabled:async()=>true,
  getActiveResearchPlan:async()=>structuredClone(plan),saveActiveResearchPlan:async p=>{plan=structuredClone(p);},
  acquireBidLease:async()=>1,releaseBidLease:noop,claimDay:async()=>1,releaseDay:noop,
  finishDay:noop,getDayReport:noop,saveDayReport:noop,saveReport:noop,
  getDailySlots:async()=>structuredClone(state),saveDailySlots:async(_,s)=>{state=structuredClone(s);}};
 const fetcher=async(url,opts)=>{
  const reply=payload=>({ok:true,status:200,json:async()=>structuredClone(payload)});
  if(opts.method==='PUT'){
   const s=live.find(s=>url.pathname.endsWith('/'+s._id));
   assert.ok(s&&!writes.has(s._id));
   const rule=plan.rows.find(r=>r.subscriptionId===s._id);
   assert.equal(rule.pendingVenue,'all4');
   assert.equal(rule.partialPrice,40);
   assert.equal(state.pendingWrite,true);
   const body=JSON.parse(opts.body);
   assert.ok(matchesVenue(body,'all4'));
   assert.equal(body.portalsAutobuyMaxPrice,rule.pendingMarketPrice);
   assert.equal(body.portalsAutobuyQuantity,1);
   Object.assign(s,body,{autobuyTonnel:true});
   writes.add(s._id);
   return reply({});
  }
  if(url.pathname.endsWith('/user/me'))return reply({tonBalance:100,isAutobuyEnabled:true});
  if(url.pathname.endsWith('/user/subscriptions'))return reply(live);
  const index=sources.findIndex(m=>url.pathname.includes('/search/'+m+'/'));
  assert.ok(index>=0);
  return reply([{giftNumber:String(index+101),modelName:url.searchParams.get('models'),backdropName:'Black',
   currency:index%2?'ton':'TON',normalizedPrice:50+index*.5}]);
 };
 const variantReader=async(collection,model,backdrop,key,{now})=>({collection,model,backdrop,ok:true,complete:true,
  week:{count:4,q1:50},day:{count:1,q1:50},historyDays:7,valueSales:historyAt(now)});
 const apply=(key,opts)=>applyPortfolio(key,{...opts,fetcher,marketReader:readCrossMarket,variantReader,pause:noop});
 const tick=message=>checkDailySlots({message,key:'mock',store,apply,now:new Date('2026-12-28T05:30Z'),
  reader:async()=>({ok:true,data:structuredClone(live)}),send:async s=>sent.push(s),enqueue:async(_,m)=>jobs.push(m)});
 await tick();
 for(let i=0;i<30;i++)await tick(jobs.shift());
 assert.equal(jobs.length,0);
 assert.equal(writes.size,30);
 assert.equal(plan.rows.filter(r=>matchesPlan(live[r.slot-1],r)&&r.venue==='all4').length,30);
 assert.ok(live.every(s=>matchesVenue(s,'all4')&&s.portalsAutobuy&&s.portalsAutobuyQuantity===1));
 assert.deepEqual([live[0],live[29]],manual);
 assert.equal(sent.length,1);
 assert.match(sent[0],/включено 32\/32 · на всех четырёх площадках 32/);
});
