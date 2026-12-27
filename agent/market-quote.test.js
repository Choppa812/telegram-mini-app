import test from 'node:test';
import assert from 'node:assert/strict';
import {marketQuote} from './market-quote.js';
import {validPoolEvidence} from './pool-evidence.js';
import {observeQuote} from './learning.js';
const at=Date.UTC(2026,11,12,12),hour=3600000;
const t={collection:'Card',model:'Ace',backdrop:'Black'};
const prices=Array(9).fill(50);
const history=(p=prices)=>({ok:true,complete:true,historyDays:7,
 valueSales:p.map((normalizedPrice,i)=>({...t,market:'mrkt',number:i+1,normalizedPrice,
 soldAt:new Date(at-[1,7,28,30,54,66,76,80,113][i]*hour).toISOString()}))});
const books=()=>({...t,ok:true,rows:['tg','mrkt','portals','onchain'].map(market=>{
 const listings=market==='mrkt'?[{price:50,number:11},{price:51,number:12}]:[];
 return {market,count:listings.length,floor:listings[0]?.price??null,observedAt:at,listings};
})});
const quote=(h=history(),b=books(),extra={},row={})=>marketQuote({...t,...row},h,b,
 {now:at,marketNow:at,balance:100,fees:{},...extra});
test('completed transactions set the quote even with zero entries at our price',()=>{
 const base=quote();
 assert.ok(validPoolEvidence(base));
 assert.equal(base.value.entries,0);
 assert.equal(base.ceiling,46);
 for(const old of [2,48,1000])assert.deepEqual(quote(undefined,undefined,{},{
  ceiling:old,approvedCeiling:old,partialPrice:old}),base);
 assert.equal(quote(undefined,undefined,{executionCap:43}).ceiling,43);
 assert.ok(quote(history([48,48,48,48,48])).ceiling<base.ceiling);
});
test('volume and dispersion change the required return on all-in cost, even with custom fees',()=>{
 for(const [p,roi] of [[prices,.03],[prices.slice(0,5),.05],[[50,50,50,50,50,66,66,66,66],.07]]){
  const q=quote(history(p),books(),{fees:{mrkt:{buyFee:.045,sellFee:.04,transfer:1}}});
  assert.equal(q.value?.requiredReturn,roi);
  assert.ok(validPoolEvidence(q));
  const cost=q.ceiling*1.045+1;
  assert.ok(q.value.exit*.96-cost>=Math.max(1.5,cost*roi)-1e-8);
  assert.ok(q.ceiling<=q.weekly.cap);
 }
 assert.equal(quote(undefined,undefined,{balance:44}).ceiling,42.71);
 assert.equal(quote(undefined,undefined,{balance:10}).value,undefined);
});
test('illiquid, stale, mismatched and unconfirmed combinations never authorize a bid',()=>{
 const h=history();h.valueSales.forEach(s=>s.number=2);
 const b=books();b.rows[1].listings[1].number=11;
 const x=books();x.rows[2].observedAt-=121000;
 const mix=history();mix.valueSales.slice(1).forEach(s=>s.model='Other');
 for(const q of [quote(h),quote(mix),quote(history([50,50])),quote(undefined,b),quote(undefined,x),
  quote({...history(),complete:false}),quote(undefined,undefined,{venue:'tg'}),
  quote(undefined,undefined,{}, {backdrop:'Onyx Black'}),quote(undefined,undefined,{}, {paperOnly:true})])
  assert.equal(q.value,undefined);
});
test('new forecasts learn from subsequent resale demand regardless of any historic bid',()=>{
 for(const bid of [10,70]){
  const p={...t,market:'mrkt',at:at-96*hour,exit:49,bid,marketBased:true};
  const run={study:{due:[p],scored:[]}};
  observeQuote(run,t,history(),at);
  assert.equal(run.study.scored[0].result,'supported');
 }
});
