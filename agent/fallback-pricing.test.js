import test from 'node:test';
import assert from 'node:assert/strict';
import {fallbackPick,validPartialCoverage} from './fallback-pricing.js';
import {limitPick} from './limit-value.js';
import {readCrossMarket} from './cross.js';
import {applyPortfolio,applyPortfolioSlot} from './portfolio.js';
import {partialSlotSnapshot} from './partial-plan.js';
import {venueFlags,giftKey} from './value-policy.js';
import {readPaperSlice} from './paper-runner.js';
import {comparisonText,paperComparison,studyFallback} from './paper-fallback.js';

const now=Date.now(),hour=3600000,noop=async()=>{};
const target={collection:'Test Gift',model:'Example',backdrop:'Black'};
const costs={buyFee:.03,sellFee:.02,transfer:.30,delayHours:0};
const snapshot={...target,observedAt:now-360000,floor:50.90};
const options={now,balance:100,cap:49,venue:'mrkt',allowWatch:true,fees:{mrkt:costs},snapshot};
const sale=(number,h,price=50,market='mrkt')=>({...target,number,market,normalizedPrice:price,soldAt:new Date(now-hour*h).toISOString()});
const normal=()=>[sale(1,112,46),sale(2,89),sale(3,40),sale(4,21),sale(5,9)];
const lower=()=>[sale(1,112,46),sale(2,89,49.50),sale(3,18),sale(4,12),sale(5,9)];
const history=(valueSales=normal())=>({...target,ok:true,historyDays:7,complete:true,valueSales,week:{count:valueSales.length,q1:50},day:{count:1}});
const book=(market,...prices)=>({market,observedAt:now,count:prices.length,floor:prices[0]??null,
  listings:prices.map((price,i)=>({...target,price,number:100*(['tg','portals','mrkt','onchain'].indexOf(market)+1)+i}))});
const market=(fail='onchain',error='HTTP_503')=>({...target,ok:!fail,
 rows:[book('tg',52,53),book('portals',51,52),book('mrkt',51.50,52),book('onchain',54)].map(row=>row.market===fail?{market:fail,error}:row)});
const pick=(sales=normal(),books=market(),opts={})=>fallbackPick(target,history(sales),books,{...options,...opts});

test('one temporary outage uses verified peers, a recent snapshot, exact costs and a higher margin',()=>{
 assert.equal(limitPick(target,history(),market(),options).reason,'EXACT_MARKET_UNAVAILABLE');
 const full=pick(normal(),market(null));
 assert.deepEqual(full.snapshot,{...target,floor:51,observedAt:now});
 const partial=pick();
 assert.equal(partial.value.coverage,3);
 assert.equal(partial.value.missingMarket,'onchain');
 assert.ok(Math.abs(partial.value.minMargin-3.5)<1e-8);
 assert.equal(partial.ceiling,43.88);
 assert.equal(partial.snapshot.observedAt,snapshot.observedAt);
 assert.ok(partial.ceiling<full.ceiling);
 assert.equal(pick(normal(),market(),{cap:42}).ceiling,42);
 assert.equal(fallbackPick({...target,partialPrice:41},history(),market(),options).ceiling,41);
 const row={...target,...partial,market:market(),fallbackAllowed:true,fallbackSnapshot:partial.snapshot,checkedAt:now};
 for(const r of row.market.rows)delete r.listings;
 assert.equal(validPartialCoverage(row),true);
 assert.equal(validPartialCoverage({...row,fallbackAllowed:false}),false);
 assert.equal(validPartialCoverage({...row,checkedAt:now+121000}),false);
 assert.equal(validPartialCoverage({...row,fallbackSnapshot:{...snapshot,floor:40}}),false);
 assert.equal(validPartialCoverage({...row,value:{...row.value,estimatedFees:true}}),false);
});

test('lower exit is bound to completed sales and original demand checks, never invented from asks',()=>{
 assert.equal(limitPick(target,history(lower()),market(null),options).reason,'NO_VERIFIED_VENUE');
 const result=pick(lower(),market(null));
 assert.equal(result.value.exit,49.5);
 assert.equal(result.value.baseExit,50);
 assert.equal(result.value.fallbackMode,'lower');
 assert.equal(result.ceiling,44.40);
 assert.equal(pick(lower()).ceiling,43.44);
 for(const rows of [
  [sale(1,8),sale(2,9),sale(3,90,50,'portals')],
  [sale(1,8),sale(1,55),sale(1,120),sale(2,90,50,'portals')],
  [sale(1,95),sale(2,99),sale(3,141)],
  [sale(1,89,43),sale(2,8),sale(3,9)],
 ])assert.equal(pick(rows).value,undefined);
 assert.equal(pick(lower(),market(null),{fees:{}}).value,undefined);
 assert.equal(pick(normal(),market(),{allowWatch:false}).value,undefined);
 assert.equal(pick(normal(),market(),{balance:22}).value,undefined);
 assert.equal(fallbackPick(target,{...history(),complete:false},market(),options).value,undefined);
});

test('do not mask missing target, bad credentials, stale data, thin books or duplicate serials',()=>{
 assert.equal(pick(normal(),market('mrkt')).reason,'TEMPORARY_MARKET_UNAVAILABLE');
 assert.equal(pick(normal(),market('tg','HTTP_403')).reason,'MARKET_ACCESS_DENIED');
 assert.equal(pick(normal(),market('tg','INVALID_JSON')).reason,'EXACT_MARKET_UNAVAILABLE');
 for(const stale of [undefined,{...snapshot,model:'other'},{...snapshot,observedAt:now-901000},
   {...snapshot,floor:39},{...snapshot,observedAt:now+1}]){
  assert.equal(pick(normal(),market(),{snapshot:stale}).value,undefined);
 }
 for(const alter of [
  rows=>{rows[0]={market:'tg',error:'HTTP_429'};},
  rows=>{rows[0].observedAt=now-121000;},
  rows=>{rows[2].listings[1].number=rows[2].listings[0].number;},
  rows=>{rows[2].listings[1].model='Wrong';},
  rows=>{rows[2].listings[1].backdrop='Onyx Black';},
  rows=>{rows[2]=book('mrkt');},
  rows=>{rows[0]=book('tg');rows[1]=book('portals');},
  rows=>{rows[0]=book('tg');rows[1].listings.forEach((v,i)=>{v.number=rows[2].listings[i].number;});},
 ]){
  const books=market();alter(books.rows);
  assert.equal(pick(normal(),books).value,undefined,alter.toString());
 }
 assert.equal(pick(normal(),market(),{fees:{}}).value,undefined);
});

test('a late read retries only the failing venue and leaves successful empty books empty',async()=>{
 const hits={};
 const result=await readCrossMarket('Example','test',async(url,request)=>{
  const venue=url.pathname.split('/')[3];
  assert.equal(request.method,'GET');
  hits[venue]=(hits[venue]??0)+1;
  if(venue==='onchain'&&hits[venue]<=3)return {ok:false,status:503};
  return {ok:true,status:200,json:async()=>[]};
 },noop,'Black','Model',{captureListings:true,retryMissing:true,parallelBooks:true});
 assert.equal(result.ok,true);
 assert.deepEqual(hits,{tg:1,portals:1,mrkt:1,onchain:4});
 assert.ok(result.rows.every(r=>r.count===0&&r.floor===null));
});

test('only the paper portfolio may simulate lower exits and 3 of 4 with estimated fees',async()=>{
 const params={now,marketNow:now,capital:100,fees:{}};
 const full=studyFallback(target,history(),market(null),params);
 assert.equal(full.shadow.synthetic,true);
 assert.ok(full.shadow.stressPrice>0&&full.shadow.stressPrice<full.shadow.price);
 assert.equal(full.quote,undefined,'synthetic missing book must not create a signal');
 const reduced=studyFallback(target,history(lower()),market(null),params);
 assert.equal(reduced.quote.value.exit,49.5);
 assert.equal(reduced.quote.value.paperOnly,true);
 assert.equal(reduced.quote.value.estimatedFees,true);
 assert.equal(fallbackPick(reduced.quote,history(),market(null),options).reason,'INVALID_VARIANT');
 assert.equal(pick(lower(),market(null),{fees:{}}).value,undefined);
 const read=prior=>readPaperSlice({...target,evaluate:true},{
  universe:{},capital:100,fees:{},fallbackSnapshots:{[giftKey(target)]:prior}},
  {clock:()=>now,marketReader:async()=>market(),variantReader:async()=>({...history(),sales:normal()})});
 const partial=await read(snapshot);
 assert.equal(partial.partial,true);
 assert.equal(partial.candidate.value.paperOnly,true);
 assert.equal(partial.candidate.value.coverage,3);
 assert.equal(partial.candidate.value.tier,'reserve');
 assert.equal(partial.shadow.synthetic,undefined);
 assert.equal((await read({...snapshot,observedAt:now-901000})).error,'market');
 const report=paperComparison([reduced,full,partial],now);
 assert.equal(report.lower,1);assert.equal(report.partial,1);
 assert.equal(report.passed,2);assert.equal(report.checked,2);
 assert.match(comparisonText(report),/искусственный отказ/);
});

function fixture(){
 const slot={_id:'a'.repeat(24),collectionName:'Other',modelNames:[],symbolNames:[],backdropNames:[],
  portalsAutobuy:false,portalsAutobuyQuantity:0,portalsAutobuyMaxPrice:null,...venueFlags(null)};
 const row={...target,slot:1,subscriptionId:slot._id,original:'Other',venue:'mrkt',manualActivation:true,
  partial:true,allowWatch:true,limitMode:true,pricing:'value',fallbackAllowed:true,minWeek:3,minDay:0,
  ceiling:49,fallbackSnapshot:snapshot,partialFlags:venueFlags('mrkt'),replaces:partialSlotSnapshot(slot)};
 const writes=[],guards=[];
 const reply=data=>({ok:true,status:200,json:async()=>structuredClone(data)});
 const fetcher=async(url,req)=>{
  const path=new URL(url).pathname;
  if(path.endsWith('/user/subscriptions'))return reply([slot]);
  if(path.endsWith('/user/me'))return reply({tonBalance:100,isAutobuyEnabled:true});
  assert.equal(req.method,'PUT');
  const body=JSON.parse(req.body);
  writes.push(body);Object.assign(slot,body);
  return reply(null);
 };
 const handlers={portfolio:[row],fetcher,pause:noop,beforeWrite:async args=>{guards.push(args);},
  variantReader:async()=>history(),marketReader:async()=>market()};
 return {row,writes,guards,slot,
  run:(extra={})=>applyPortfolioSlot(1,'test',{...handlers,...extra,allowManualActivation:true,allowApprovedReplacement:true}),
  daily:(extra={})=>applyPortfolio('test',{...handlers,...extra,continueOnMarketError:true})};
}

test('partial activation still requires explicit approval and passes the latest slots to the guard',async t=>{
 const original=process.env.VALUE_MARKET_FEES;
 t.after(()=>{if(original===undefined)delete process.env.VALUE_MARKET_FEES;else process.env.VALUE_MARKET_FEES=original;});
 process.env.VALUE_MARKET_FEES=JSON.stringify(options.fees);
 const f=fixture();
 const answer=await f.run();
 assert.equal(answer.price,43.88);assert.equal(answer.missingMarket,'onchain');
 assert.equal(f.guards[0].slots[0]._id,f.row.subscriptionId);
 assert.equal(f.guards[0].slots[0].portalsAutobuy,false);
 assert.equal(f.writes.length,1);assert.equal(f.writes[0].autobuyMrkt,true);
 assert.equal(f.writes[0].autobuyPortals,false);assert.equal(f.writes[0].autobuyTg,false);
 f.row.partialPrice=answer.price;
 const stale=await f.daily({marketReader:async()=>market('mrkt')});
 assert.equal(stale.skipped,1);assert.equal(f.writes.length,1);
 const refreshed=await f.daily({marketReader:async()=>market(null)});
 assert.equal(refreshed.fallbackSnapshot.floor,51);
 f.row.partialPrice=refreshed.lastPrice;
 const disabled=await f.daily({variantReader:async()=>history([])});
 assert.equal(disabled.disabled,true);
 assert.deepEqual(disabled.disabledSnapshot,partialSlotSnapshot(f.slot));
 const g=fixture();delete g.row.fallbackAllowed;
 await assert.rejects(g.run(),/TEMPORARY_MARKET_UNAVAILABLE/);
 await assert.rejects(g.run({marketReader:async()=>market('tg','HTTP_401')}),/MARKET_ACCESS_DENIED/);
 assert.equal(g.writes.length,0);
});
