import test from 'node:test';
import assert from 'node:assert/strict';
import {historyDepthEvidence} from './history-depth.js';

const now=Date.parse('2026-12-27T18:00Z'),HOUR=3600000;
const target={collection:'Test Card',model:'Ace',backdrop:'Black'};
const options={now,venue:'mrkt',exit:50};
const sale=(number,hours,price=50,change={})=>({collectionName:'TestCard',modelName:'Ace',backdropName:'Black',
 market:'mrkt',number,normalizedPrice:price,soldAt:new Date(now-hours*HOUR).toISOString(),...change});
const sales=()=>[sale(1,2),sale(2,32),sale(3,78),sale(4,120),
 sale(5,195),sale(6,212),sale(7,270),sale(8,295),sale(9,314)];
const history=(valueSales=sales(),historyDays=14)=>({...target,ok:true,complete:true,historyDays,valueSales});
const inspect=(rows,days=14)=>historyDepthEvidence(target,history(rows,days),options);

test('repeated sales near target count even without a single cheap entry or known bid',()=>{
 const h=history(),frozen=JSON.stringify(h);
 const result=historyDepthEvidence(target,h,options);
 assert.deepEqual({...result,score:undefined},{market:'mrkt',historyDays:14,count14:9,count30:null,
  median14:50,median30:null,weekSales:4,weekMedian:50,recentSales:2,recentMedian:50,
  weekExits:4,recentExits:2,demandDays:7,spread:0,decline:0,stable:true,score:undefined});
 assert.ok(result.score>0&&result.score<=1);
 assert.deepEqual(historyDepthEvidence({...target,ceiling:1,partialPrice:1},h,{...options,cap:1}),result);
 assert.deepEqual(historyDepthEvidence({...target,ceiling:100,partialPrice:70},h,{...options,cap:100}),result);
 assert.equal(JSON.stringify(h),frozen);
 assert.ok(!('confirmed' in result)&&!('price' in result));
});
test('monthly data remain distinct from the last fortnight and use actual medians, not isolated premiums',()=>{
 const rows=[...sales(),sale(11,410,49),sale(12,510,51),sale(13,700,400),sale(14,721)];
 const full=inspect(rows,30);
 assert.equal(full.count30,12);assert.equal(full.count14,9);
 assert.equal(full.median30,50);assert.equal(full.median14,50);assert.equal(full.stable,true);
 assert.equal(full.demandDays,8);
 assert.deepEqual(inspect(rows,14),inspect(sales(),14));
 const averaged=inspect(sales().map((s,i)=>i===0?{...s,normalizedPrice:52}:s));
 assert.equal(averaged.recentMedian,51);
});
test('different routes, other gift attributes, duplicate serials and invalid sales never inflate volume',()=>{
 const noise=[{market:'portals'},{modelName:'Else'},{backdropName:'Onyx Black'},{collectionName:'Other'},
   {currency:'stars'},{normalizedPrice:0},{number:null},{soldAt:'invalid'}, {market:'onchain'},
   {soldAt:new Date(now+10000).toISOString()}].map((x,i)=>sale(i+10,1,55,x));
 noise.push(sale(null,130,50,{slug:'TestCard-00001'}));
 assert.deepEqual(inspect([...sales(),...noise]),inspect(sales()));
 const telegram=historyDepthEvidence(target,history(sales().map(r=>({...r,market:'tg'}))),{...options,venue:'telegram'});
 assert.equal(telegram.market,'telegram');assert.equal(telegram.weekSales,4);
 for(const change of [{backdrop:'Onyx Black'},{model:'Else'},{venue:'portals'},{collection:'Other'}]){
  assert.equal(historyDepthEvidence({...target,...change},history(),options),null);
 }
});
test('missing history, incomplete windows and stale evidence cannot support ranking',()=>{
 for(const change of [{ok:false},{historyDays:7},{historyDays:21},{complete:false},{model:'Other'},{valueSales:null}]){
  assert.equal(historyDepthEvidence(target,{...history(),...change},options),null);
 }
 for(const change of [{venue:'onchain'},{venue:'tonnel'},{exit:NaN},{exit:0},{venue:undefined}]){
  assert.equal(historyDepthEvidence(target,history(),{...options,...change}),null);
 }
 assert.equal(inspect(sales().slice(0,7)),null);
 assert.equal(inspect(sales().slice(2).concat(sale(13,110))),null);
 assert.equal(inspect(sales().map(s=>({...s,soldAt:new Date(now-HOUR).toISOString()}))),null);
});
test('clusters, a lone premium or only historical demand do not improve scores',()=>{
 const burst=sales().map((s,i)=>i<4?sale(i+1,i+1):s);
 assert.equal(inspect(burst).score,0);
 const old=sales().map((s,i)=>i===0?sale(i+1,2,100):i<4?{...s,normalizedPrice:49}:s);
 assert.equal(inspect(old).weekExits,0);assert.equal(inspect(old).score,0);
 const once=sales().map((s,i)=>i>0&&i<4?{...s,normalizedPrice:49}:s);
 assert.equal(inspect(once).score,0);
 const stale=sales().map((s,i)=>i<2?{...s,normalizedPrice:49}:s);
 assert.equal(inspect(stale).weekExits,2);assert.equal(inspect(stale).recentExits,0);
 assert.equal(inspect(stale).score,0);
});
test('a material drop versus either prior period or large dispersion penalizes ranking',()=>{
 const higher=sales().map((s,i)=>i>=4?{...s,normalizedPrice:58}:s);
 for(const result of [inspect(higher),inspect([...sales(),sale(10,400,60),sale(11,500,60),sale(12,600,60)],30),
    inspect(sales().map((s,i)=>i%3===0?{...s,normalizedPrice:30}:s))]){
  assert.equal(result.stable,false);assert.ok(result.score<0&&result.score>=-1);
 }
});
