import test from 'node:test';
import assert from 'node:assert/strict';
import {paperPick,paperPriority,paperRank} from './paper-selection.js';
import {valuePick} from './value-policy.js';
import {advancePaper} from './paper-trading.js';

const now=Date.parse('2026-12-01T12:00Z'),hour=3600000;
const target={collection:'Test Gift',model:'Winter',backdrop:'Black'};
const opts={now,capital:100,fees:{}};
const sale=(n,h,price=50,extra={})=>({slug:'TestGift-'+n,market:'portals',normalizedPrice:price,
 collectionName:'TestGift',modelName:'Winter',backdropName:'Black',soldAt:new Date(now-hour*h).toISOString(),...extra});
const series=ages=>ages.map((h,i)=>sale(i+1,h));
const thin=series([2,44,220]);
const extended=series([2,26,44,74,201,333,421,510]);
const standard=[...series([2,10,26,30,39,45]),sale(7,46,45),sale(8,70,46)];
const history=sales=>({ok:true,complete:true,...target,sales:sales.filter(s=>Date.parse(s.soldAt)>=now-168*hour),
 valueSales:sales,historyDays:30});
const ask=(number,price=50)=>({price,number});
const market=(config={portals:[ask(1),ask(2)]})=>({ok:true,...target,
 rows:['tg','mrkt','portals','onchain'].map(name=>{
  const listings=config[name]??[];
  return {market:name,listings,count:listings.length,floor:listings[0]?.price??null};
 })});
const pick=(sales,books=market(),options=opts)=>paperPick(target,history(sales),books,options);
const priority=(sales,balance=opts.capital)=>paperPriority({...target,sales},balance,now);

test('ordinary and monthly tiers retain existing valuations, tagged for simulation only',()=>{
 for(const [tier,sales] of [['standard',standard],['extended',extended]]){
  const confirmed=valuePick(target,history(sales),market(),{now,balance:100,cap:100,fees:{},paperStudy:true});
  const {candidate}=pick(sales);
  assert.equal(candidate.ceiling,confirmed.ceiling);
  assert.deepEqual(candidate.value,{...confirmed.value,paperOnly:true,tier});
  assert.ok(priority(sales)>0);
 }
 assert.equal(pick(standard).candidate.value.watch,false);
 assert.ok(priority(standard)>priority(thin));
});

test('priority omits only impossible weekly, venue, or affordability conditions',()=>{
 const pair=series([72,90]);
 assert.ok(priority(pair,25.75)>0);
 assert.equal(priority(pair,25.74),0);
 assert.equal(priority(series([1,18])),0);
 assert.equal(priority(series([73,105])),0);
 assert.equal(priority([sale(1,2),sale(2,30,50,{market:'tg'})]),0);
 assert.equal(priority([sale(1,2),sale(2,169)]),0);
 assert.ok(priority([sale(1,2,50,{market:'tg'}),sale(2,26,50,{market:'telegram'})])>0);
 assert.equal(paperPriority({...target,backdrop:'Onyx Black',sales:standard},100,now),0);
});

test('thin reserve uses repeated demand at the same venue and budgets all costs',()=>{
 const fees={portals:{buyFee:.06,sellFee:.05,transfer:.21,delayHours:24}};
 const {candidate}=pick(thin,market(),{...opts,capital:40,fees});
 const v=candidate.value;
 assert.equal(v.tier,'reserve');
 assert.equal(v.paperOnly,true);
 assert.equal(v.watch,true);
 assert.equal(v.demand,2);
 assert.equal(v.routeWeek,2);
 assert.equal(v.week,2);
 assert.equal(v.exit,49.99);
 assert.equal(v.price,37.53);
 assert.equal(candidate.ceiling,v.price);
 assert.ok(v.exit*.95-v.price*1.06-.21>=1.5);
 assert.ok(v.price*1.06+.21<=40);
 assert.equal(v.delayHours,24);
 assert.equal(valuePick(target,history(thin),market(),{now,balance:100,cap:100}).value,undefined);
 for(const cost of [{blocked:true},{buyFee:-1},{sellFee:1},{transfer:90},{delayHours:72}])
  assert.equal(pick(thin,market(),{...opts,fees:{portals:cost}}).candidate,undefined);
 assert.equal(pick(thin,market(),{...opts,capital:10}).candidate,undefined);
});

test('no bid on isolated or duplicate asks, single sales or repeat trades of the same serial',()=>{
 for(const sales of [standard,extended,thin]){
  assert.equal(pick(sales,market({portals:[ask(1)]})).candidate,undefined);
  assert.equal(pick(sales,market({portals:[ask(1),{slug:'TestGift-001',price:50}]})).candidate,undefined);
 }
 assert.equal(pick([sale(1,1)]).candidate,undefined);
 assert.equal(pick(thin.slice(0,2)).candidate,undefined);
 const repeated=[sale(1,1),sale('001',27),sale(2,40,50,{slug:null,number:1}),sale(3,240)];
 assert.equal(priority(repeated),0);
 assert.equal(pick(repeated).candidate,undefined);
 const duplicate=[sale(1,1,50,{_id:'a'}),sale(2,30,50,{_id:'a'}),sale(3,240)];
 assert.equal(pick(duplicate).candidate,undefined);
});

test('a second venue can only corroborate supply, never demand or a higher target',()=>{
 const books=market({portals:[ask(1)],tg:[ask(2,46)],mrkt:[ask(3,44)]});
 const {value}=pick(thin,books).candidate;
 assert.equal(value.crossCheck,true);
 assert.equal(value.tier,'reserve');
 assert.equal(value.exit,43.99);
 assert.ok(value.price<pick(thin).candidate.value.price);
 assert.equal(pick(thin,market({portals:[ask(1)],tg:[ask(1)]})).candidate,undefined);
 assert.equal(pick(thin,market({portals:[ask(1)],tg:[ask(2,57.51)]})).candidate,undefined);
 assert.equal(pick(thin,market({portals:[ask(1)],onchain:[ask(2)]})).candidate,undefined);
 assert.equal(pick(thin,books,{...opts,fees:{telegram:{blocked:true},mrkt:{blocked:true}}}).candidate,undefined);
 assert.equal(pick([sale(1,2),sale(2,44,50,{market:'tg'}),sale(3,220)],books).candidate,undefined);
});

test('reject incomplete or mismatched history and market, unsupported currency, stale or declining sales',()=>{
 const h=history(thin),books=market();
 for(const bad of [{ok:false},{historyDays:0},{complete:false},{model:'Other'},{collection:'Other'},{backdrop:'Blue'}])
  assert.equal(paperPick(target,{...h,...bad},books,opts).reason,'EXACT_SALES_UNAVAILABLE');
 for(const bad of [{ok:false},{rows:books.rows.slice(1)},{model:'Other'},{collection:'Other'},{backdrop:'Blue'}])
  assert.equal(pick(thin,{...books,...bad}).reason,'EXACT_MARKET_UNAVAILABLE');
 for(const bad of [{currency:'stars'},{backdropName:'Blue'},{modelName:'Other'},{collectionName:'Other'},{slug:null},
    {soldAt:new Date(now+hour).toISOString()},{market:'tonnel'}])
  assert.equal(pick([sale(1,1,50,bad),...thin.slice(1)]).candidate,undefined);
 assert.equal(pick(series([1,15,222])).candidate,undefined);
 assert.equal(pick(series([74,105,222])).candidate,undefined);
 assert.equal(pick([sale(1,5,50),sale(2,44,90),sale(3,222)]).candidate,undefined);
 assert.equal(pick([...thin,sale(4,240,100),sale(5,300,100)]).candidate,undefined);
});

test('rank the entire pool, cap Chill Flame at three, deduplicate and fill only eligible virtual slots',()=>{
 const sample=pick(thin).candidate;
 const many=Array.from({length:80},(_,i)=>({...sample,model:String(i),collection:i>=74?'Chill Flame':'Other',
  value:{...sample.value,score:i*10}}));
 const strict=pick(standard).candidate;
 const monthly={...pick(extended).candidate,model:'Monthly'};
 const pool=[...many,{...sample,backdrop:'Other'},strict,monthly,...many];
 const chosen=paperRank(pool,32);
 assert.equal(chosen.length,32);
 assert.equal(chosen[0],strict);
 assert.equal(chosen[1],monthly);
 assert.equal(chosen[2],many.at(-1));
 assert.equal(chosen.filter(r=>r.collection==='Chill Flame').length,3);
 assert.equal(new Set(chosen.map(r=>r.model)).size,32);
 assert.deepEqual(paperRank(pool.reverse(),32),chosen);
 assert.equal(paperRank([sample,sample],32).length,1);
 assert.deepEqual(paperRank(pool,0),[]);
 const proposed=chosen.map((row,i)=>({...row,...row.value,slot:String(i+1)}));
 const state=advancePaper(null,{now,id:'study',balance:100,proposed});
 assert.equal(state.proposed.signals.length,32);
 assert.equal(state.proposed.invalid,0);
 assert.equal(state.proposed.open.length,0);
 assert.equal(state.proposed.cashNano,100e9);
});
