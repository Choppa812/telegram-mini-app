import test from 'node:test';
import assert from 'node:assert/strict';
import {processResearchStep,startResearch,selectAdditions,researchDetails} from './portfolio-research.js';
import {limitEvidence} from './limit-discovery.js';
import {researchToken,mayConfirm} from './research-confirmation.js';
import {partialPlan} from './partial-plan.js';
import {startResearchApply} from './research-apply.js';
import {planView} from './bot-views.js';
import {venueFlags} from './value-policy.js';

const now=Date.now();
const target=(model,collection='Gift')=>({collection,backdrop:'Black',model});
const sales=(model,collection)=>[30,50,100].map((h,i)=>({
 number:i+1,soldAt:new Date(now-h*3600000).toISOString(),market:'mrkt',
 normalizedPrice:50,collectionName:collection,modelName:model,backdropName:'Black'
}));

async function fixture(count,live){
 const slots=Array.from({length:count},(_,i)=>({_id:String(i),portalsAutobuy:i<live,
  ...venueFlags(i<live?'mrkt':null),modelNames:['Existing'+i],collectionName:'Active '+Math.floor(i/3),backdropNames:['Black'],
  portalsAutobuyQuantity:i<live?1:0,portalsAutobuyMaxPrice:40}));
 const queue=[],sent=[];
 let active=null,run=null;
 const store={acquireCatalogLease:async()=>1,releaseCatalogLease:async()=>{},isPaused:async()=>false,
  getActiveResearchPlan:async()=>structuredClone(active),saveActiveResearchPlan:async p=>{active=structuredClone(p);},
  getResearchRun:async()=>structuredClone(run),saveResearchRun:async r=>{run=JSON.parse(JSON.stringify(r));}};
 const accountReader=async path=>({ok:true,data:path==='/user/me'?{tonBalance:100}:structuredClone(slots)});
 const args={store,key:'test',accountReader,reader:accountReader,enqueue:async(_,m)=>queue.push(m),send:async(text,options)=>sent.push({text,options})};
 await startResearch({...args,all:true});
 const deps={...args,scan:async(_,opts)=>{
  assert.equal(opts.limitDiscovery,true);
  const first=opts.offset*3,collection='Gift '+opts.offset;
  return {catalogTotal:Math.ceil((count+2)/3),startedAt:new Date(now).toISOString(),collections:[{collection,complete:true,
   combinations:Array.from({length:Math.min(3,count+2-first)},(_,i)=>{
    const r=target('Winter'+(i+first),collection);
    return {...r,day:{count:0},week:{count:3},distinctWeek:3,limitEvidence:limitEvidence(r,sales(r.model,collection),now)};
   })}]};
 },variantReader:async (collection,model)=>({ok:true,complete:true,day:{count:0},week:{count:3,q1:50},
  valueSales:sales(model,collection),historyDays:30}),supplyReader:async()=>({}),
 marketReader:async(collection,key,fetcher,wait,backdrop,model,opts)=>{
  assert.equal(opts.captureListings,true);
  assert.equal(opts.parallelBooks,true);
  if(model==='Winter0')throw Error('NETWORK');
  return {ok:true,...target(model,collection),rows:['tg','mrkt','onchain','portals'].map(market=>market==='mrkt'?
   {market,floor:50,listings:[{price:50,number:100},{price:51,number:101}]}:{market,floor:null,listings:[]})};
 }};
 while(queue.length)await processResearchStep(queue.shift(),deps);
 assert.equal(active,null);
 return {run,args,queue,sent,active:()=>active,slots};
}

test('expanded analysis fills eligible vacancies dynamically, binds the specific pricing rule and only publishes after confirmation',async()=>{
 for(const [count,live] of [[32,6],[4,0],[39,7]]){
  const f=await fixture(count,live);
  const {run,args}=f,n=count-live;
  assert.equal(run.status,live?'insufficient':'completed');
  assert.equal(run.partialPreview.additions.length,n);
  assert.equal(run.partialPreview.active,live);
  assert.ok(run.partialPreview.additions.every(r=>r.limitMode&&r.slot>live));
  assert.equal(run.rejected.filter(r=>r.reason==='EXACT_MARKET_UNAVAILABLE').length,1);
  assert.equal(mayConfirm(run),true);
  const token=researchToken(run),changed=structuredClone(run);
  delete changed.selected[0].value.mode;
  assert.notEqual(researchToken(changed),token);
  assert.throws(()=>partialPlan(changed),/INVALID_VALUE_TARGET/);
  const view=await planView(args);
  assert.ok(view.text.includes('будут работать '+count+' из '+count));
  assert.ok(view.text.includes('реже'));
  assert.ok(view.text.includes('По цене ставки или ниже за неделю были сделки у 0 из '+n));
  assert.match(researchDetails(run,0),/Разных номеров за 24 ч \/ 7 дн. — 0 \/ 3/);
  assert.equal(f.active(),null);
  await startResearchApply({...args,confirmation:token});
  assert.equal(f.queue.length,1);
  assert.equal(f.active().additions.length,n);
  assert.ok(f.active().rows.every(r=>r.limitMode&&r.minDay===0&&r.minWeek===3&&r.venue==='mrkt'&&r.partial));
 }
});

test('a full shortlist may not bypass the additive guard or bad evidence',async()=>{
 const {run}=await fixture(2,0);
 for(const changes of [{routeWeek:1},{day:-1},{demand:1},{net:.1},{sellFee:.9},{paperOnly:true}]){
  const r=structuredClone(run);
  Object.assign(r.selected[0].value,changes);
  assert.throws(()=>partialPlan(r),/INVALID_VALUE_TARGET|PAPER_ONLY/);
 }
 delete run.partialPreview;
 assert.equal(mayConfirm(run),false);
});

test('active Chill Flame slots count first, prices with past fills beat unreachable ones',()=>{
 const slots=[0,1,2,3].map(i=>({portalsAutobuy:i<2,collectionName:'Chill Flame',modelNames:['M'+i]}));
 const row=(model,entries,collection='Chill Flame')=>({...target(model),collection,value:{entries,score:1,watch:true,mode:'limit'}});
 const selected=selectAdditions({slots,slotTarget:4,qualified:[row('A',0),row('B',1),row('C',0,'Gift'),row('D',0,'Gift')]});
 assert.deepEqual(selected.map(r=>r.model),['B','C']);
});
