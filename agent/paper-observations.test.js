import test from 'node:test';
import assert from 'node:assert/strict';
import {advancePaper,paperText} from './paper-trading.js';

const start=Date.parse('2026-12-01T10:00:00Z');
const time=h=>start+h*3_600_000;
const route={collection:'Card',model:'Ace',backdrop:'Black',market:'portals'};
const offer=(number,h,price,extra={})=>({...route,observedAt:time(h),number,price,...extra});
const sale=(number,h,normalizedPrice,extra={})=>({...route,soldAt:new Date(time(h)).toISOString(),number,normalizedPrice,...extra});
const order={...route,slot:'1',price:10,exit:13};
const launch=(fields={})=>advancePaper(null,{id:'start',now:start,balance:40,baseline:[order],proposed:[order],...fields});
const step=(s,h,fields)=>advancePaper(s,{id:'step'+h,now:time(h),...fields});
const roundTrip=s=>JSON.parse(JSON.stringify(s));

test('a confirmed markdown fills at the observed price once, independently for each strategy',()=>{
 const previous=step(launch({proposed:[{...order,price:8}]}),1,{listings:[offer(1,1,11)]});
 const frozen=JSON.stringify(previous);
 const low=step(roundTrip(previous),2,{listings:[offer(null,2,9,{slug:'Card-001'}),offer(1,2,9)]});
 assert.equal(JSON.stringify(previous),frozen);
 assert.equal(low.observed.listings,0);
 assert.equal(low.baseline.open.length,1);
 assert.equal(low.baseline.open[0].costNano,9_270_000_000);
 assert.equal(low.baseline.cashNano,30_730_000_000);
 assert.equal(low.baseline.observations.cuts,1);
 assert.equal(low.baseline.observations.cutEntries,1);
 assert.equal(low.proposed.open.length,0);
 assert.equal(low.proposed.observations.cuts,0);
 assert.equal(step(low,2,{listings:[offer(1,2,9)]}),low);
 const next=step(low,3,{listings:[offer(1,3,8)]});
 assert.equal(next.proposed.open.length,1);
 assert.equal(next.proposed.observations.cutEntries,1);
 assert.equal(next.baseline.observations.cutEntries,1);
 assert.equal(next.baseline.open.length,1);
 assert.match(paperText(next),/Уценок до лимита — 1, из них виртуальных покупок — 1/);
});

test('the initial snapshot may anchor a cut, while a changed bid and stale prices cannot cause retrospective fills',()=>{
 const initial=launch({listings:[offer(1,0,11),offer(2,0,10)]});
 assert.equal(initial.baseline.open.length,0);
 assert.equal(step(initial,1,{listings:[offer(1,1,10)]}).baseline.observations.cutEntries,1);
 const changed=step(initial,1,{proposed:[{...order,price:12}],listings:[offer(1,1,11),offer(2,1,10)]});
 const still=step(changed,2,{listings:[offer(1,2,9),offer(2,2,9)]});
 assert.equal(still.baseline.open.length,1);
 assert.equal(still.proposed.open.length,0);
 const late=step(initial,1,{listings:[offer(2,0,15)]});
 assert.equal(step(late,2,{listings:[offer(2,2,9)]}).baseline.open.length,0);
 const missing=step(initial,1,{listings:[]});
 assert.equal(step(missing,2,{listings:[offer(1,2,9)]}).baseline.open.length,0);
 const different=step(initial,1,{listings:[offer(1,1,15,{model:'Different'})]});
 assert.equal(step(different,2,{listings:[offer(1,2,9)]}).baseline.open.length,0);
});

test('pause and resume discard previous anchors, and replayed orders cannot buy the same serial again',()=>{
 const first=launch({listings:[offer(1,0,12)]});
 assert.equal(step(first,1,{paused:true,listings:[offer(1,1,9)]}),first);
 const resumed=step(first,3,{since:time(2),listings:[offer(1,3,9)],sales:[sale(2,2,8)]});
 assert.equal(resumed.baseline.open.length,0);
 assert.equal(resumed.baseline.observations.sales,0);
 const entered=step(resumed,5,{listings:[offer(1,5,9),offer(1,4,11)]});
 assert.equal(entered.baseline.open.length,1);
 const closed=step(entered,8,{baseline:[order],sales:[sale(2,6,14),sale(3,7,14)],listings:[offer(1,8,11)]});
 assert.equal(closed.baseline.closed,1);
 const duplicate=step(closed,9,{listings:[offer(1,9,9)]});
 assert.equal(duplicate.baseline.open.length,0);
 assert.equal(duplicate.baseline.observations.cutEntries,1);
});

test('a crossed price without enough cash is reported once but does not release or spend funds',()=>{
 const first=launch({balance:8,listings:[offer(1,0,11)]});
 const next=step(first,2,{listings:[offer(1,1,9),offer(1,2,8)]});
 assert.equal(next.baseline.observations.cuts,1);
 assert.equal(next.baseline.observations.cutEntries,0);
 assert.equal(next.baseline.skippedBalance,1);
 assert.equal(next.baseline.cashNano,8_000_000_000);
 assert.equal(next.baseline.open.length,0);
});

test('completed sales inside the previous limits are counted separately from fills with no retroactive or duplicate records',()=>{
 const initial=launch({baseline:[order,{...order,slot:'2'}],proposed:[{...order,price:7}]});
 const sales=[sale(1,0,8),sale(2,1,10),sale(null,1,10,{slug:'Card-002'}),sale(3,2,11),sale(4,3,6),
   sale(5,3,7,{model:'Other'}),sale(6,3,7,{market:'tg'}),sale(7,3,7,{backdrop:'Onyx Black'})];
 const first=step(initial,4,{sales,proposed:[{...order,price:12}]});
 assert.deepEqual(first.baseline.observations,{since:start,cuts:0,cutEntries:0,sales:3,inLimit:2});
 assert.equal(first.proposed.observations.inLimit,1);
 for(const book of [first.baseline,first.proposed]){
  assert.equal(book.open.length+book.closed,0);
  assert.equal(book.cashNano,first.startNano);
  assert.equal(book.profitNano,0);
 }
 const next=step(roundTrip(first),6,{sales:[...sales,sale(8,3.5,9),sale(9,5,11)]});
 assert.equal(next.baseline.observations.inLimit,3);
 assert.equal(next.proposed.observations.inLimit,2);
 assert.equal(next.baseline.observations.sales,5);
 assert.equal(next.proposed.observations.sales,4);
 assert.match(paperText(next),/Продаж рынка в лимите — 3 из 5/);
 assert.match(paperText(next),/не засчитываются как покупки/);
});

test('existing snapshots without ask history cannot infer a price cut or backfill new statistics',()=>{
 const old=step(launch(),4,{listings:[offer(1,4,11)],sales:[sale(2,1,8)]});
 for(const book of [old.baseline,old.proposed]){
  delete book.observations;
  delete book.filled;
  delete book.signals[0].aboveLimit;
 }
 const migrated=step(old,5,{listings:[offer(1,5,9)],sales:[sale(3,3,7)]});
 assert.equal(migrated.proposed.open.length,0);
 assert.equal(migrated.proposed.observations.since,time(4));
 assert.equal(migrated.proposed.observations.cuts,0);
 assert.equal(migrated.proposed.observations.inLimit,0);
 assert.equal(migrated.iterations,3);
 assert.doesNotThrow(()=>paperText(old));
});
