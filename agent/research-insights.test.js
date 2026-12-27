import test from 'node:test';
import assert from 'node:assert/strict';
import {startResearch,processResearchStep} from './portfolio-research.js';
import {evidenceSummary} from './weekly-pricing.js';
import {recordDemand,demandText,inspectBackground,auditVacancies} from './research-insights.js';
import {reviewSkipped} from './slot-review.js';
import {venueFlags,VALUE_VERSION} from './value-policy.js';
import {scanCatalog} from './catalog-scan.js';
import {freeForAutomatic} from './automatic.js';
import {mayConfirm,previousKey} from './research-confirmation.js';
const H=3600000;
const t={collection:'Card',model:'Ace',backdrop:'Black'};
const value={market:'mrkt',exit:49.99,net:1.75,buyFee:.03,sellFee:.02,transfer:0,delayHours:0};
const now=Date.now();
const event=(h,price)=>({market:'mrkt',time:now-h*H,price});
const history=()=>({ok:true,complete:true,week:{count:9,q1:50},day:{count:2,q1:50},historyDays:7,
 valueSales:[1,3,28,30,39,50,59,61,72].map((h,i)=>({number:i+1,market:'mrkt',normalizedPrice:50,soldAt:new Date(now-h*H).toISOString()}))});
const market=()=>({...t,ok:true,rows:['tg','mrkt','portals','onchain'].map(m=>{
 const listings=m==='mrkt'?[{number:8,price:50},{number:9,price:51}]:[];
 return {market:m,floor:listings[0]?.price??null,count:listings.length,listings,observedAt:Date.now()};
})});
test('failed weekly screens distinguish the entry, exit and subsequent timing',()=>{
 const summary=sales=>evidenceSummary({sales,median:50,cap:46,floor:50,discount:.08},{value,ceiling:46},now);
 const run={screened:3,qualified:[summary([event(50,50),event(1,50)]),summary([event(30,44),event(12,50)]),
  summary([event(41,50),event(12,50),event(4,44)])].map(weekly=>({weekly}))};
 recordDemand(run);run.qualified=[];
 assert.deepEqual(run.demandStats,{noEntry:1,poorExit:1,noPair:1,other:0});
 assert.match(demandText(run),/Без входа в лимите 1/);
 assert.equal(summary([event(50,44),event(22,50),event(1,50)]).confirmed,true);
});
test('read-only repair of a pre-upgrade preview checks the gap and original forecasts, never double counts or publishes',async()=>{
 const old={status:'completed',id:'old',rows:[]};
 const live=[{_id:'one',portalsAutobuy:false,portalsAutobuyQuantity:0,...venueFlags(null)}];
 const startedAt=now-300000;
 let run={id:'preview',startedAt,finishedAt:now-100000,scope:'Black',automatic:true,weekly:true,previewOnly:true,
  limitSearch:true,fullCatalog:true,valuationVersion:VALUE_VERSION,maxPerCollection:3,slotTarget:1,slots:live,balance:100,
  previousKey:previousKey(old),collectionCaps:{'Chill Flame':3},qualified:[],reserves:[],selected:[],reserveTarget:10,
  discoveryTotal:2,coverage:[{collection:'Card',complete:true},{collection:'Gap',complete:false,error:'PAGE_LIMIT_REACHED'}],
  screened:1,index:2,candidates:[t,{...t,model:'other'}],rejected:[],status:'insufficient'};
 const pending=[{...t,market:'mrkt',bid:46,exit:49.99,delay:0,at:now-101000}];
 const queue=[],sent=[],scans=[],quotes=[];
 const store={isPaused:async()=>false,acquireCatalogLease:async()=>1,releaseCatalogLease:async()=>{},
  getResearchRun:async()=>structuredClone(run),saveResearchRun:async r=>{run=structuredClone(r);},
  getLearning:async()=>({pending:structuredClone(pending),version:1,observed:[],missed:0}),
  saveLearning:async data=>{assert.deepEqual(data.pending,pending);return 1;},getTrades:async()=>[],
  getActiveResearchPlan:async()=>old,saveActiveResearchPlan:async()=>assert.fail('write')};
 const deps={store,key:'mock',enqueue:async(_,m)=>queue.push(m),send:async m=>sent.push(m),
  accountReader:async p=>({ok:true,data:p==='/user/me'?{tonBalance:100}:live}),
  scan:async(_,opts)=>{scans.push([opts.offset,opts.maxPages]);return {catalogTotal:2,startedAt:new Date().toISOString(),collections:[{complete:true,collection:'Gap',combinations:[]}]};},
  variantReader:async(c,m)=>{quotes.push(m);return history();},marketReader:async()=>market(),supplyReader:async()=>({})};
 assert.match(await startResearch({...deps,retry:true}),/Без записи/);
 while(queue.length){const m=queue.shift();assert.equal(m.kind,'research');await processResearchStep(m,deps);}
 assert.deepEqual(scans,[[1,100]]);assert.deepEqual(quotes,['Ace']);assert.equal(run.screened,1);
 assert.equal(run.lesson.tracked,1);assert.equal(run.demandStats.noEntry,1);
 assert.equal(mayConfirm(run),false);assert.equal(sent.length,1);assert.match(sent[0],/Досбор Black · 2\/2/);
});
test('diagnostic counters contain no account, position or forecast details and tolerate unavailable stats',async()=>{
 const lines=[],log=x=>lines.push(x),run={automatic:true,finishedAt:now,slots:[{private:'redacted'}]};
 const state={lastAt:now,iterations:21,proposed:{closed:2,profitNano:12343210,open:[{slug:'redacted'}]}};
 await inspectBackground({getPaper:async()=>state},run,now,log);
 await inspectBackground({getPaper:async()=>{throw Error('offline');}},run,now,log);
 assert.equal(lines.length,1);assert.match(lines[0],/"rounds":21/);assert.doesNotMatch(lines[0],/12343210|redacted/);
});
test('slot review never recommends a historical cap with no trade in range',async()=>{
 const off={_id:'s',portalsAutobuy:false,...venueFlags(null)};
 const row={...t,slot:1,subscriptionId:'s',partialSkipped:true,replaces:off,venue:'mrkt',pricing:'value',allowWatch:true,ceiling:50,minWeek:8};
 const result=await reviewSkipped(1,{now,store:{getActiveResearchPlan:async()=>({status:'completed',partial:true,rows:[row]}),isAutopilotEnabled:async()=>true},
  reader:async path=>({ok:true,data:path==='/user/me'?{tonBalance:100}:[off]}),historyReader:async()=>history(),marketReader:async()=>market()});
 assert.match(result,/Нет сопоставимых сделок в пределах лимита/);
 assert.doesNotMatch(result,/подходит цена/);
});
test('diagnostic counters distinguish unmapped stops from earlier controller disables without printing identities',()=>{
 const slots=['one','two','three','four'].map(_id=>({_id,collectionName:'Card',modelNames:['Ace'],backdropNames:['Black'],
  portalsAutobuy:false,portalsAutobuyQuantity:0,portalsAutobuyMaxPrice:0,...venueFlags(null)}));
 const rows=slots.slice(1).map((s,i)=>({...t,subscriptionId:s._id,partialSkipped:i>0,partialPrice:12}));
 rows[2].vacant=slots[3];
 assert.deepEqual(auditVacancies({slots},{rows}),{unmapped:1,noDisable:1,zeroCap:1,exact:1});
});
test('history paging accepts only previously observed overlap, not new out-of-order or stalled pages',async()=>{
 const trades=Array.from({length:22},(_,i)=>({_id:String(i),modelName:'Ace',backdropName:'Black',market:'mrkt',
  normalizedPrice:50,soldAt:new Date(now-(i+1)*H).toISOString()}));
 const scan=async tail=>(await scanCatalog('test',{now,historyOnly:true,backdrop:'Black',pause:async()=>{},
  fetcher:async(url,params)=>({ok:true,json:async()=>!params.body?[{name:'Card'}]:
   {content:JSON.parse(params.body).page===0?trades.slice(0,20):tail}})})).collections[0];
 const success=await scan(trades.slice(17));
 assert.equal(success.complete,true);assert.equal(success.observedSales,22);
 assert.equal((await scan([{...trades[17],_id:'unexpected'}])).error,'UNSORTED_HISTORY');
 assert.equal((await scan(trades.slice(0,20))).error,'UNSORTED_HISTORY');
});
test('a provider-cleared legacy price needs the exact retained live row and a verified controller stop',()=>{
 const previous={_id:'s',collectionName:'Card',modelNames:['Ace'],backdropNames:['Black'],portalsAutobuy:true,
  portalsAutobuyMaxPrice:46,portalsAutobuyQuantity:1,...venueFlags('mrkt')};
 const off={...previous,portalsAutobuy:false,portalsAutobuyQuantity:0,portalsAutobuyMaxPrice:null,...venueFlags(null)};
 const row={...t,subscriptionId:'s',partial:true,partialPrice:46,ceiling:50,venue:'mrkt',pricing:'value',
  partialFlags:venueFlags('mrkt'),preserveExisting:true,partialSkipped:true,replaces:previous};
 const plan={rows:[row],partial:true,additions:[],status:'completed'};
 assert.deepEqual(freeForAutomatic([off],plan),['s']);
 for(const change of [{portalsAutobuyMaxPrice:0},{portalsAutobuyMaxPrice:12},{autobuyMrkt:true},
   {modelNames:['Other']},{portalsAutobuyQuantity:1},{numberPattern:'11'}])
   assert.deepEqual(freeForAutomatic([{...off,...change}],plan),[]);
 for(const change of [{partialSkipped:false},{partialPrice:44},{preserveExisting:false},{vacant:previous},{venue:'portals'}])
   assert.deepEqual(freeForAutomatic([off],{...plan,rows:[{...row,...change}]}),[]);
 for(const change of [{status:'blocked'},{additions:['s']},{automatic:true},{reservePolicy:{pendingWrite:{slot:1}}}])
   assert.deepEqual(freeForAutomatic([off],{...plan,...change}),[]);
});
test('local fallback checks a full time window and never uses a non-Black gift',async()=>{
 const read=async collectionName=>{
  const calls=[];
  const result=await scanCatalog('test',{now,historyOnly:true,limitDiscovery:true,filterLocally:true,backdrop:'Black',pause:async()=>{},
   fetcher:async(url,params)=>({ok:true,json:async()=>{
    if(!params.body)return [{name:'Card'}];
    const body=JSON.parse(params.body);assert.equal(body.backdrops,undefined);calls.push(body.page);
    if(body.page===1)return {content:[]};
    return {content:['Black','Onyx Black'].map((backdropName,i)=>({_id:String(i),modelName:'Ace',backdropName,collectionName,
     normalizedPrice:50,soldAt:new Date(now-H).toISOString()}))};
   }})});
  return {calls,row:result.collections[0]};
 };
 const {calls,row}=await read('Card');assert.deepEqual(calls,[0,1]);assert.equal(row.complete,true);assert.equal(row.observedSales,1);
 assert.equal((await read('Other')).row.complete,false);
});
test('unsupported Black requires a matching nonempty collection dictionary and consistent sales sample',async()=>{
 const check=async (names,sold='Grey',name='Card')=>{
  const data={name,models:[{name:'Ace'}],backdrops:names.map(name=>({name}))};
  const result=await scanCatalog('unit',{historyOnly:true,limitDiscovery:true,filterLocally:true,backdrop:'Black',pause:async()=>{},
   fetcher:async(url,params)=>({ok:true,json:async()=>!params.body?(url.pathname.endsWith('collections')?[{name:'Card'}]:data):
    {content:JSON.parse(params.body).page?[]:[{_id:'a',collectionName:'Card',modelName:'Ace',backdropName:sold,
      soldAt:new Date(now-3000).toISOString(),normalizedPrice:23}]}})});
  return result.collections[0];
 };
 const excluded=await check(['Grey','Onyx Black']);
 assert.equal(excluded.excludedBlack,true);assert.equal(excluded.complete,false);assert.equal(excluded.combinations.length,0);
 for(const params of [[['Grey','Black']],[[]],[['Grey'],'Black'],[['Grey'],'Grey','Other']]){
  assert.ok(!(await check(...params)).excludedBlack);
 }
});
