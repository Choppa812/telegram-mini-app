import test from 'node:test';
import assert from 'node:assert/strict';
import {marketQuote} from './market-quote.js';
import {limitSales} from './limit-value.js';
import {weeklyLimit} from './weekly-pricing.js';
import {validPoolEvidence} from './pool-evidence.js';

const now=Date.UTC(2026,11,15,12),hour=3600000;
const target={collection:'Card',model:'Ace',backdrop:'Black'};
const names=['tg','portals','mrkt','onchain'];
const sale=(number,age,market,normalizedPrice=50,extra={})=>({...target,market,number,normalizedPrice,
 soldAt:new Date(now-hour*age).toISOString(),...extra});
const week=[1,6,24,36,56,77,85,109].map((h,i)=>sale(i+1,h,names[i%4]));
const history=(valueSales=week,historyDays=7)=>({...target,ok:true,complete:true,historyDays,valueSales});
const ask=(number,price=50)=>({number,price});
const books=(config={tg:[ask(11)],portals:[ask(12,51)]})=>({...target,ok:true,rows:names.map(market=>{
 const listings=config[market]??[];
 return {market,count:listings.length,floor:listings.length?Math.min(...listings.map(l=>l.price)):null,observedAt:now,listings};
})});
const quote=(h=history(),b=books(),extra={})=>marketQuote(target,h,b,
 {now,marketNow:now,balance:100,fees:{},allMarkets:true,...extra});

test('one quote uses recurring exits across venues even when no individual venue qualifies',()=>{
 const h=history([sale(1,2,'tg'),sale(2,30,'portals',52),sale(3,80,'onchain',48)]);
 const b=books({mrkt:[ask(11,55)],onchain:[ask(12,56)]});
 const q=quote(h,b);
 assert.ok(validPoolEvidence(q));
 assert.equal(q.value.market,'all');
 assert.equal(q.weekly.proof.market,'all');
 assert.deepEqual([q.value.week,q.value.routeWeek,q.value.demand,q.weekly.median,q.ceiling],[3,3,2,50,45]);
 assert.deepEqual(quote(h,b,{venue:'tg'}),q);
 assert.equal(quote(h,b,{allMarkets:false}).value,undefined);
 assert.equal(quote(h,b,{allMarkets:'true'}).value,undefined);
 assert.equal(weeklyLimit(target,h,b,now,true).cap,q.weekly.cap);
 assert.equal(weeklyLimit(target,h,b,now).error,'INSUFFICIENT_UNIQUE_SALES');
 h.valueSales[2].normalizedPrice=52;
 const changed=quote(h,b);
 assert.equal(changed.weekly.median,52);
 assert.ok(changed.ceiling>q.ceiling);
});

test('sales are counted once by serial across sources and once per transaction, on supported markets only',()=>{
 const data=[sale(4,44,'mrkt',51,{_id:'a'}),sale(5,46,'tg',90,{_id:'a'}),
  sale(1,5,'portals',90),sale(null,2,'Onchain',49,{slug:'Card-00001'}),
  sale(2,3,'tg'),sale(3,1,'MRKT'),sale(6,1,'tonnel'),sale(7,1,'other'),sale(8,1,'all'),
  sale(9,1,'tg',50,{currency:'stars'}),sale(10,1,'onchain',51,{modelName:'Else'}),
  sale(11,1,'mrkt',50,{backdrop:'Onyx Black'}),sale(12,1,'onchain',50,{collectionName:'Other'}),
  sale(13,169,'onchain'),sale(14,-1,'onchain'),sale(null,1,'onchain')];
 const sold=limitSales(target,data,now,7,true);
 assert.deepEqual(sold.map(s=>[s.market,s.price]),[['mrkt',51],['telegram',50],['onchain',49],['mrkt',50]]);
 assert.deepEqual(limitSales(target,[...data].reverse(),now,7,true),sold);
 assert.equal(limitSales(target,data,now).some(s=>s.market==='onchain'),false);
 assert.equal(quote(history(data)).value.week,4);
});

test('all listings affect risk, while duplicate offers take their lowest price and do not inflate depth',()=>{
 const config={tg:[ask(11),ask(12,51),ask(13,52)],portals:[{slug:'Card-0011',price:49},ask(14,55)],
  mrkt:[ask(15,70)],onchain:[ask(16,90)]};
 const q=quote(history(),books(config));
 assert.ok(validPoolEvidence(q));
 assert.deepEqual([q.value.askCount,q.value.askQ1,q.value.askMedian,q.value.competition],[6,51.25,53.5,3]);
 assert.equal(q.value.askSpread,15/53.5);
 assert.equal(q.weekly.floor,49);
 assert.equal(q.weekly.discount,.15);
 assert.equal(q.ceiling,41.65);
 const low=quote(history(),books({...config,portals:[{slug:'Card-0011',price:49},ask(14,52)],
  mrkt:[ask(15,52)],onchain:[ask(16,52)]}));
 assert.equal(low.weekly.discount,.08);
 assert.ok(low.ceiling>q.ceiling);
 const reversed=books(config);
 reversed.rows.reverse();
 assert.deepEqual(quote(history([...week].reverse()),reversed),q);
 const duplicate=books({tg:[ask(11)],onchain:[{slug:'Card-00011',price:51},ask(12,80)]});
 assert.equal(quote(history(),duplicate).value,undefined);
});

test('the cheapest Onchain listing constrains the exit and bid, an expensive outlier never raises them',()=>{
 const base=quote();
 assert.equal(base.ceiling,46);
 const low=quote(history(),books({tg:[ask(11),ask(12,51)],onchain:[ask(13,48)]}));
 assert.equal(low.weekly.floor,48);
 assert.equal(low.value.exit,47.99);
 assert.ok(low.ceiling<=48*.92);
 const high=quote(history(),books({tg:[ask(11),ask(12,51)],onchain:[ask(13,5000)]}));
 assert.ok(high.ceiling<=base.ceiling&&high.value.exit<=base.value.exit);
 assert.equal(high.value.askCount,3);
});

test('worst costs and delay include empty purchase books, never a watch-only venue',()=>{
 const fees={telegram:{buyFee:.06},mrkt:{transfer:.8,delayHours:50},portals:{sellFee:.05},
   onchain:{blocked:true,transfer:1000}};
 const q=quote(undefined,undefined,{fees,balance:44});
 assert.ok(validPoolEvidence(q));
 const v=q.value;
 assert.deepEqual([v.buyFee,v.sellFee,v.transfer,v.delayHours],[.06,.05,.8,50]);
 assert.equal(q.ceiling,40.75);
 const total=q.ceiling*1.06+.8;
 assert.ok(total<=44&&v.exit*.95-total>=Math.max(1.5,v.requiredReturn*total));
 assert.equal(quote(undefined,undefined,{executionCap:42.999}).ceiling,42.99);
 assert.equal(quote(undefined,undefined,{balance:10}).value,undefined);
 for(const bad of [null,{blocked:true},{delayHours:72},{sellFee:1},{transfer:-1},{buyFee:NaN}]){
  assert.equal(quote(undefined,undefined,{fees:{mrkt:bad}}).reason,'UNKNOWN_ROUTE_COSTS');
 }
});

test('aggregate 14 and 30 day history rejects a decline even when each venue has too little prior data',()=>{
 const earlier=[188,208,248,298].map((h,i)=>sale(i+20,h,names[i]));
 const month=[420,490,516].map((h,i)=>sale(i+30,h,names[i],65));
 const stable=quote(history([...week,...earlier],14));
 assert.equal(stable.value.median14,50);
 assert.ok(stable.value.depthScore>0);
 assert.equal(quote(history([...week,...earlier.map(s=>({...s,normalizedPrice:60}))],14)).value,undefined);
 assert.equal(quote(history([...week,...earlier,...month],30)).value,undefined);
 assert.deepEqual(quote(history([...week,...earlier,...month],14)),stable);
});

test('incomplete or stale sources and unsupported demand cannot authorize all switches',()=>{
 for(const edit of [b=>b.rows.pop(),b=>b.rows[3].observedAt-=121000,b=>b.rows[3].error='HTTP_503',
  b=>b.rows[0].listings[0].model='Other',b=>b.rows[0].count++,b=>b.rows[1].market='tg',
  b=>b.rows[0].floor=48,b=>b.rows[0].listings[0].currency='stars',b=>b.rows[0]=null]){
  const b=books();edit(b);
  assert.equal(quote(history(),b).reason,'EXACT_MARKET_UNAVAILABLE');
 }
 for(const h of [{...history(),complete:false},{...history(),collection:'Other'},
  history(week.map(s=>({...s,number:1}))),history(week.map(s=>({...s,soldAt:new Date(now-hour).toISOString()}))),
  history([sale(1,88,'tg'),sale(2,90,'mrkt'),sale(3,125,'onchain')])]){
  assert.equal(quote(h).value,undefined);
 }
});

test('stored all-market proofs require pooled sales, verified supply, matching costs and return',()=>{
 const q=JSON.parse(JSON.stringify(quote()));
 assert.ok(validPoolEvidence(q));
 for(const override of [{routeWeek:3},{coverage:3},{competition:1},{askCount:1},{askMedian:40},{askSpread:-1},
    {buyFee:.01},{delayHours:72},{transfer:3},{requiredReturn:.07},{net:999}]){
  assert.equal(validPoolEvidence({...q,value:{...q.value,...override}}),false);
 }
 const legacy={...q,value:{...q.value,hits72:2,entries:2},weekly:{...q.weekly,proof:null}};
 assert.equal(validPoolEvidence(legacy),false);
 q.weekly.proof.market='mrkt';
 assert.equal(validPoolEvidence(q),false);
});
