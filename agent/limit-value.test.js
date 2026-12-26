import test from 'node:test';
import assert from 'node:assert/strict';
import {limitPick,limitSales,evidenceRank} from './limit-value.js';
import {valuePick} from './value-policy.js';
import {readVariant} from './variants.js';
import {readCrossMarket} from './cross.js';

const now=Date.parse('2026-12-01T12:00Z'),hour=3600000;
const target={collection:'Test Gift',model:'Winter',backdrop:'Black'};
const options={now,balance:100,cap:100,fees:{}};
const sale=(n,h,price=50,extra={})=>({slug:'TestGift-'+n,market:'portals',normalizedPrice:price,
 collectionName:'TestGift',modelName:'Winter',backdropName:'Black',soldAt:new Date(now-hour*h).toISOString(),...extra});
const week=[sale(1,30),sale(2,50),sale(3,120,51,{market:'tg'})];
const history=(valueSales=week,historyDays=30)=>({ok:true,complete:true,...target,valueSales,historyDays});
const ask=(number,price=50)=>({price,number,model:target.model});
const market=(config={portals:[ask(1),ask(2)]})=>({ok:true,...target,
 rows:['tg','mrkt','portals','onchain'].map(name=>{
  const listings=config[name]??[];
  return {market:name,listings,count:listings.length,floor:listings[0]?.price??null};
 })});
const pick=(sales=week,books=market(),opts={})=>limitPick(target,history(sales),books,{...options,...opts});

test('30-day comparisons distinguish a repeatable pattern from cheap old prices, without raising a cap or implying a weekly fill',()=>{
 const older=[sale(4,200,50),sale(5,230,45),sale(6,250,51),sale(7,291,44)];
 const base=pick(),extended=pick([...week,...older]);
 const v=extended.value;
 assert.equal(v.entries,0);
 assert.equal(v.entries30,2);
 assert.equal(v.hits30,2);
 assert.equal(v.repeated30,true);
 assert.equal(v.watch,true);
 assert.ok(evidenceRank(v)>evidenceRank(base.value));
 assert.equal(extended.ceiling,base.ceiling);
 const unrelated=pick([...week,sale(4,280,44),sale(5,256,50,{market:'mrkt'}),sale(6,500,25)]);
 assert.equal(unrelated.value.entries30,1);
 assert.equal(unrelated.value.hits30,0);
 assert.equal(evidenceRank(unrelated.value),0);
 assert.equal(limitPick(target,history([...week,...older],14),market(),options).value.entries30,undefined);
 assert.equal(pick([...week,...older],market(),{fees:{portals:{delayHours:42}}}).value.hits30,0);
});

test('a slower week can justify a lower owner-reviewed limit without changing strict pricing',()=>{
 assert.equal(valuePick(target,history(),market(),options).value,undefined);
 const proposal=pick(),v=proposal.value;
 assert.equal(v.mode,'limit');
 assert.equal(v.paperOnly,undefined);
 assert.equal(v.watch,true);
 assert.deepEqual([v.day,v.week,v.routeWeek,v.month,v.demand,v.entries],[0,3,2,3,2,0]);
 assert.equal(v.market,'portals');
 assert.equal(v.exit,49.99);
 assert.equal(v.price,45.13);
 assert.equal(proposal.ceiling,v.price);
 assert.ok(v.net>=v.minMargin&&v.minMargin>1.5);
 assert.equal(pick(week,market(),{allowWatch:false}).reason,'NO_REPEATED_FOLLOW_THROUGH');
 assert.equal(pick(week,market(),{venue:'mrkt'}).value,undefined);
 assert.deepEqual(pick(week,market(),{venue:v.market,cap:v.price,allowWatch:v.watch}),proposal);
});

test('requires complete matching data and never authorizes a paper candidate',()=>{
 const h=history(),m=market();
 for(const variant of [{...target,backdrop:'Onyx Black'},{...target,paperOnly:true},{...target,value:{paperOnly:true}}])
  assert.equal(limitPick(variant,h,m,options).value,undefined);
 for(const override of [{ok:false},{historyDays:6},{complete:false},{valueSales:null},{model:'Other'},{backdrop:'Onyx Black'},{collection:'Other'}])
  assert.equal(limitPick(target,{...h,...override},m,options).reason,'EXACT_SALES_UNAVAILABLE');
 for(const override of [{ok:false},{model:'Other'},{backdrop:'Red'},{collection:'Other'},
     {rows:m.rows.slice(1)},{rows:[m.rows[1],...m.rows.slice(1)]},
     {rows:m.rows.map(r=>r.market==='tg'?{...r,error:'NETWORK'}:r)},
     {rows:m.rows.map(r=>r.market==='portals'?{...r,listings:undefined}:r)},
     {rows:m.rows.map(r=>r.market==='portals'?{...r,floor:99}:r)}])
  assert.equal(limitPick(target,h,{...m,...override},options).reason,'EXACT_MARKET_UNAVAILABLE');
});

test('three distinct weekly serials plus recent same-venue demand at least 18 hours apart',()=>{
 const base=week.slice(0,2);
 for(const extra of [sale(3,169),sale(3,-1),sale(3,100,50,{currency:'stars'}),sale(3,100,50,{market:'onchain'}),
    sale(3,100,50,{market:'tonnel'}),sale(3,100,50,{modelName:'Other'}),sale(3,100,50,{backdropName:'Onyx Black'}),
    sale(3,100,50,{collectionName:'Other'}),sale(3,100,50,{slug:null}),sale(3,100,50,{slug:null,number:1}),
    sale('0002',100),sale(4,110,200)])
  assert.equal(pick([...base,extra]).value,undefined);
 const duplicates=[sale(1,60,50,{_id:'a'}),sale(2,24,50,{_id:'a'}),week[2]];
 assert.equal(pick(duplicates).value,undefined);
 assert.equal(pick([sale(1,72),sale(2,90),week[2]]).value.market,'portals');
 assert.equal(pick([sale(1,73),sale(2,96),week[2]]).value,undefined);
 assert.equal(pick([sale(1,1),sale(2,18),week[2]]).value,undefined);
 assert.equal(pick([sale(1,1),sale(2,36,50,{market:'mrkt'}),week[2]]).value,undefined);
 const moved=limitSales(target,[...week,sale(1,1,39,{market:'telegram',slug:null,serial:'001'})],now);
 assert.equal(moved.length,3);
 assert.deepEqual(moved.at(-1),{market:'telegram',time:now-hour,price:39});
});

test('two nearby identifiable offers, lower foreign asks constrain the exit but cannot replace local demand',()=>{
 for(const config of [{portals:[ask(1)]},{portals:[ask(1),ask(1)]},
    {portals:[ask(1),ask(60,60)]},{portals:[ask(1)],tg:[{slug:'TestGift-001',price:50}]},
    {portals:[ask(1)],onchain:[ask(2)]},{portals:[ask(1)],mrkt:[ask(2,65)]},
    {portals:[ask(1)],tg:[ask(1,57),ask(2,61)]},
    {portals:[ask(1),{...ask(2),slug:'TestGift-001'}]},
    {portals:[ask(1),ask(2)],onchain:[ask(3,30)]}])
  assert.equal(pick(week,market(config)).value,undefined);
 const books=market({portals:[ask(1)],mrkt:[ask(2,48)],onchain:[ask(3,46)]});
 const {value}=pick(week,books);
 assert.equal(value.market,'portals');
 assert.equal(value.crossCheck,true);
 assert.equal(value.exit,45.99);
 assert.ok(value.price<pick().ceiling);
 assert.equal(pick(week,books,{fees:{mrkt:{blocked:true}}}).value,undefined);
});

test('rejects falling demand and uses only periods covered by exact history',()=>{
 const old=[sale(4,172,60),sale(5,230,60),sale(6,250,60)];
 const all=[...week,...old];
 for(const period of [14,30])assert.equal(limitPick(target,history(all,period),market(),options).value,undefined);
 const short=limitPick(target,history(all,7),market(),options).value;
 assert.equal(short.month,null);
 assert.equal(short.median14,null);
 assert.equal(short.historyDays,7);
 assert.equal(pick([sale(1,1,43),sale(2,80),sale(3,100)]).value,undefined);
 assert.equal(pick([sale(1,1),sale(2,80,70),week[2]]).value,undefined);
 const stable=pick([...week,sale(4,172),sale(5,230),sale(6,500),sale(7,300)]).value;
 assert.equal(stable.median14,50);
 assert.equal(stable.median30,50);
 assert.equal(stable.month,7);
});

test('the cap, single-purchase budget and all venue expenses bind before ranking',()=>{
 const fees={portals:{buyFee:.06,sellFee:.05,transfer:.21,delayHours:24}};
 const {value}=pick(week,market(),{fees,balance:43});
 assert.equal(value.price,40.36);
 assert.ok(value.price*1.06+.21<=43&&value.exit*.95-value.price*1.06-.21>=value.minMargin);
 assert.equal(value.estimatedFees,false);
 assert.equal(pick(week,market(),{fees,cap:39.999}).ceiling,39.99);
 assert.equal(pick(week,market(),{fees:{portals:{buyFee:0}},balance:41.2}).ceiling,40);
 for(const cost of [{blocked:true},{buyFee:-1},{sellFee:1},{transfer:70},{delayHours:72}])
  assert.equal(pick(week,market(),{fees:{portals:cost}}).value,undefined);
 for(const option of [{balance:10},{cap:0},{cap:37.49},{balance:Infinity},{now:NaN}])
  assert.equal(pick(week,market(),option).value,undefined);
});

test('realistic entries and distinct later demand rank higher than an unreachable margin',()=>{
 const sample=[sale(1,1),sale(2,22,44),sale(3,32),sale(4,55,43),sale(5,60)];
 const strong=pick(sample,market(),{allowWatch:false}).value;
 assert.deepEqual([strong.watch,strong.entries,strong.hits24,strong.hits72],[false,2,2,2]);
 const low=pick(sample,market(),{cap:38}).value;
 assert.ok(low.net>strong.net&&low.score<strong.score);
 assert.equal(low.watch,true);
 const delayed=pick(sample,market(),{fees:{portals:{delayHours:48}}}).value;
 assert.equal(delayed.hits24,0);
 assert.equal(delayed.hits72,1);
 assert.equal(delayed.watch,true);
});

test('research and later verification use the same exact API shapes with live floor and budget checks',async()=>{
 let floor=50;
 const pause=async()=>{};
 const fetcher=async url=>{
  const {pathname}=new URL(url);
  const rows=pathname.includes('/history/')?{content:week}:pathname.includes('/search/portals/')?
    [sale(10,1,floor),sale(11,1,floor,{slug:'TestGift',giftNumber:11})]:[];
  return {ok:true,status:200,json:async()=>rows};
 };
 async function verify({cap,venue,balance}=options){
  const {collection,model,backdrop}=target;
  const exact=await readVariant(collection,model,backdrop,'mock',{now,valueHistory:true,excludeRetiredMarkets:true,fetcher,pause});
  const books=await readCrossMarket(collection,'mock',fetcher,pause,backdrop,model,{captureListings:true});
  return limitPick(target,exact,books,{...options,cap,venue,balance});
 }
 const proposal=await verify();
 const plan={venue:proposal.value.market,cap:proposal.ceiling,balance:options.balance};
 assert.deepEqual(await verify(plan),proposal);
 floor=48;
 assert.ok((await verify(plan)).ceiling<proposal.ceiling);
 assert.equal((await verify({...plan,balance:5})).value,undefined);
 assert.equal((await verify({...plan,venue:'mrkt'})).value,undefined);
});
