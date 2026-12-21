import test from 'node:test';
import assert from 'node:assert/strict';
import { advancePaper, paperTargets, paperText } from './paper-trading.js';

const start=Date.parse('2026-12-01T10:00:00Z'),hour=3600000;
const time=h=>start+h*hour;
const route={collection:'Card',model:'Ace',backdrop:'Black',market:'portals'};
const offer=(slug,h,price=10,extra={})=>({...route,observedAt:time(h),slug,price,...extra});
const sale=(slug,h,price=14,extra={})=>({...route,soldAt:new Date(time(h)).toISOString(),slug,normalizedPrice:price,...extra});
const bid={...route,slot:'1',price:10,exit:13,buyFee:.03,sellFee:.02,transfer:.1};
const launch=(data={})=>advancePaper(null,{id:'start',now:start,balance:11,baseline:[bid],proposed:[bid],...data});
const at=(s,h,fields={})=>advancePaper(s,{id:'step'+h,now:time(h),...fields});

test('only new listings after a frozen decision qualify, never a repeated ad, future data, or the new plan itself',()=>{
 const first=launch({listings:[offer('old',0)]});
 const frozen=JSON.stringify(first);
 const second=at(first,12,{listings:[
  offer('old',1),offer('pre',0),offer('later',13),offer('blue',3,10,{backdrop:'Blue'}),
  offer('model',4,10,{model:'Other'}),offer('fake',5,10,{currency:'stars'}),offer('other',6,10,{market:'tg'}),
  offer('above-limit',7,11),offer('',8),offer('expensive',9,11),
 ],balance:100,proposed:[{...bid,price:12}]});
 assert.equal(JSON.stringify(first),frozen);
 assert.equal(second.proposed.open.length,0);
 assert.equal(second.baseline.open.length,0);
 assert.equal(second.proposed.cashNano,11e9);
 assert.equal(second.proposed.signals[0].armedAt,time(12));
 assert.equal(second.baseline.signals[0].armedAt,start);
 assert.equal(at(second,13,{listings:[offer('expensive',13,10)]}).proposed.open.length,0);
 assert.equal(at(second,13,{listings:[offer('later',13,10)]}).proposed.open.length,1);
 assert.equal(at(second,12,{listings:[offer('never',11)]}),second);
 assert.equal(at(second,11,{baseline:[]}),second);
});

test('one slot buys once across venues, competing slots share cash within each strategy, both strategies run independently',()=>{
 const telegram={...bid,market:'telegram'};
 const other={...bid,model:'Higher',slot:'2'};
 const s=launch({baseline:[bid,telegram,other],proposed:[{...other,watch:true}]});
 const purchases=at(s,9,{listings:[
  offer('last',8,9,{model:'Higher'}),offer('b',2,5,{market:'tg'}),offer('first',1),offer('a',1.5),
 ]});
 assert.equal(purchases.baseline.open.length,1);
 assert.equal(purchases.baseline.open[0].market,'portals');
 assert.equal(purchases.baseline.skippedBalance,1);
 assert.equal(purchases.baseline.cashNano,600_000_000);
 assert.equal(purchases.baseline.signals.length,1);
 assert.equal(purchases.proposed.open[0].model,'Higher');
 assert.equal(purchases.proposed.cashNano,1_630_000_000);
 assert.equal(purchases.proposed.watchEntries,1);
 assert.equal(purchases.proposed.signals.length,0);
 assert.equal(paperTargets(purchases).length,2);
 assert.equal(paperTargets(at(purchases,10,{baseline:[],proposed:[]})).length,2);
 assert.equal(advancePaper(null,{id:'bad',now:start,balance:null}),null);
 assert.deepEqual(paperTargets(null),[]);
});

test('without a second later comparable on the same venue there is no return of cash or hypothetical profit',()=>{
 const held=at(launch(),24,{listings:[offer('Card-1',4)],sales:[
  sale('early',3),sale('same',4),sale('card-1',5),sale(null,6,16,{serial:1}),sale('Card-2',7),
  sale('Card-2',8),sale('Card-3',9,12.99),sale('Card-4',10,16,{model:'Other'}),
  sale('Card-5',11,16,{market:'mrkt'}),sale('Card-6',12,16,{backdrop:'White'}),
  sale('Card-7',13,16,{collection:'Pear'}),sale('Card-8',30),
 ]});
 assert.equal(held.baseline.closed,0);
 assert.equal(held.baseline.cashNano,600_000_000);
 const stale=at(held,80,{sales:[sale('Card-2',55)]});
 assert.equal(stale.proposed.open.length,1);
 assert.equal(stale.proposed.profitNano,0);
 assert.match(paperText(stale),/дольше 72 ч — 1/);
 const closed=at(JSON.parse(JSON.stringify(stale)),90,{sales:[sale('Card-8',85,100)]});
 const book=closed.proposed;
 assert.equal(book.closed,1);
 assert.equal(book.withinThreeDays,0);
 assert.equal(book.profitNano,2_340_000_000);
 assert.equal(book.cashNano,13_340_000_000);
 assert.deepEqual(paperTargets(closed),[]);
 assert.equal(at(closed,95,{sales:[sale('Card-8',85,100)]}).baseline.closed,1);
});

test('delay, pause and 24/72h horizons respect exact timestamps, including late arrivals',()=>{
 const s=launch({proposed:[{...bid,delayHours:24}]});
 const paused=at(s,10,{paused:true,listings:[offer('p',7)]});
 assert.equal(paused,s);
 const resumed=at(s,40,{since:time(10),listings:[offer('p',7),offer('first',11)],
  sales:[sale('one',20),sale('two',24),sale('three',35)]});
 assert.equal(resumed.baseline.withinDay,1);
 assert.equal(resumed.proposed.closed,0);
 assert.equal(resumed.proposed.open[0].entryAt,time(11));
 const next=at(resumed,84,{sales:[sale('late',32),sale('four',83)]});
 assert.equal(next.proposed.withinDay,0);
 assert.equal(next.proposed.withinThreeDays,1);
 assert.equal(next.baseline.withinThreeDays,1);
});

test('sales execute chronologically, use fixed exit, and do not release money to simultaneous purchases',()=>{
 const other={...bid,model:'High',slot:'2'};
 const s=launch({baseline:[{...bid,exit:undefined},other],proposed:[]});
 assert.equal(s.baseline.signals[0].exit,12.15);
 const next=at(s,24,{listings:[
   offer('after',13,8,{model:'High'}),offer('same-instant',12,10,{model:'High'}),offer('before',1),
  ],sales:[sale('two',12),sale('one',11)]});
 assert.equal(next.baseline.skippedBalance,1);
 assert.equal(next.baseline.closed,1);
 assert.equal(next.baseline.open[0].entryAt,time(13));
 assert.equal(next.baseline.profitNano,1_507_000_000);
 assert.equal(next.baseline.cashNano+next.baseline.open[0].costNano,next.startNano+next.baseline.profitNano);
 assert.equal(next.proposed.cashNano,next.startNano);
});

test('invalid inputs do not activate slots, and targets and the result are safe to display before and after the comparison period',()=>{
 assert.match(paperText(null),/ждёт/);
 const s=launch({baseline:[{...bid,market:'onchain'},{...bid,buyFee:-1},{...bid,blocked:true},{...bid,backdrop:'Onyx Black'}],
  proposed:[{...bid,watch:true},{...bid,market:'mrkt',watch:true}]});
 assert.equal(s.baseline.invalid,4);
 assert.equal(s.baseline.signals.length,0);
 assert.equal(paperTargets(s).length,1);
 const report=paperText(s);
 assert.match(report,/До первого сравнения/);
 assert.match(report,/Card \/ Ace/);
 assert.match(report,/резерв/);
 assert.match(report,/Реальные деньги не списываются/);
 const second=at(s,14*24,{balance:999});
 assert.equal(second.baseline.cashNano,11e9);
 assert.match(paperText(second),/Прошло 14 дн/);
 assert.ok(paperText(second).length<=3000);
});

test('only two distinct recent low serials count as downside, without booking a loss or freeing money',()=>{
 const opened=at(launch(),10,{listings:[offer('Card-1',4)],sales:[
  sale('Card-2',3,5),sale('Card-3',4,6),sale(null,5,7,{number:'1'}),
  sale('Card-4',7,9),sale(null,8,7,{serial:4}),sale('Card-5',9,8,{market:'tg'}),
 ]});
 assert.equal(opened.baseline.risks,0);
 const low=at(opened,12,{sales:[sale('Card-6',11,10.5)]});
 // Gross 10.5 is above 10.4 cost, but 10.29 after the sale fee is below it.
 assert.equal(low.proposed.risks,1);
 assert.match(paperText(low),/Под риском 1 из 1/);
 assert.match(paperText(low),/Риск Card/);
 assert.equal(low.proposed.cashNano,600_000_000);
 assert.equal(low.proposed.profitNano,0);
 assert.equal(low.proposed.open.length,1);
 assert.equal(at(low,81,{sales:[]}).proposed.risks,0);
});

test('repeating a listing at a second checkpoint or reusing its serial alias never fills an order',()=>{
 const s=launch({listings:[offer('Card-001',0)]});
 const next=at(s,24,{listings:[offer(null,23,10,{number:1}),offer('CARD-1',24,10)]});
 assert.equal(next.proposed.open.length,0);
 assert.equal(next.proposed.signals.length,1);
 assert.equal(next.observed.listings,0);
 assert.equal(at(next,24,{listings:[offer('Card-2',23)]}),next);
});

test('sales reported after the previous sweep are counted once without funding a purchase retroactively',()=>{
 const other={...bid,model:'Higher',slot:'2'};
 const first=at(launch({baseline:[bid,other]}),12,{listings:[offer('Card-1',4)]});
 const late=[sale('Card-2',10),sale('Card-3',11)];
 const second=at(first,18,{sales:late,listings:[offer('Card-4',15,10,{model:'Higher'})]});
 assert.equal(second.baseline.closed,1);
 assert.equal(second.baseline.cashNano,13_340_000_000);
 assert.equal(second.baseline.skippedBalance,1);
 assert.equal(second.baseline.open.length,0);
 const third=at(second,24,{sales:late,listings:[offer('Card-5',20,10,{model:'Higher'})]});
 assert.equal(third.baseline.open.length,1);
 assert.equal(third.baseline.closed,1);
 assert.equal(third.baseline.cashNano,2_940_000_000);
 assert.match(paperText(at(third,24*15)),/Разница результатов/);
});
