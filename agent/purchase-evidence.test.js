import test from 'node:test';
import assert from 'node:assert/strict';
import { recommendPurchase } from './purchase-evidence.js';
import {compareBids} from './opportunities.js';

test('the scenario table and purchase ranking exclude the same cheap outliers and duplicate gifts',()=>{
 const now=Date.now();
 const sales=[20,12,17.9,17.5,20,20,20,20,20,20,20].map((normalizedPrice,i)=>({
  slug:'Gift-'+(i===3?0:i),_id:String(i),market:'TG',soldAt:new Date(now-i*5*3600000).toISOString(),normalizedPrice,
 }));
 const opts={now,cap:18,balance:40,history:{day:{q1:20,count:4},week:{q1:20}},markets:['telegram'],market:{rows:[{market:'tg',floor:20}]}};
 const recommendation=recommendPurchase(sales,opts);
 const scenario=compareBids(sales,{...opts,cap:recommendation.price});
 assert.equal(scenario.standard.week,1);
 assert.equal(scenario.standard.week,recommendation.atCap);
 assert.equal(scenario.repeated,1);assert.equal(scenario.suspicious,1);
});
import { rankResearch, researchCandidates } from './portfolio-research.js';

const now = Date.parse('2026-12-02T18:00:00Z');
const sale = (slug, market, normalizedPrice, hours) => ({
  _id:`${slug}-${hours}`, slug, market, normalizedPrice, soldAt:new Date(now-hours*3600000).toISOString(),
});
const input = {
  now, cap:24,
  history:{day:{q1:29},week:{q1:30}},
  market:{rows:[{market:'tg',floor:28},{market:'portals',floor:30},{market:'mrkt',floor:28},{market:'onchain',floor:31}]},
};
const otherSales = [
  sale('T1','tg',25.9,16), sale('T2','tg',26,55), sale('T3','tg',27,89),
  sale('M1','mrkt',30,14), sale('M2','mrkt',30,28), sale('M3','mrkt',32,55), sale('O1','onchain',31,65),
];

test('a same-market exit with several sales can lower the bid and keep recurring entries',()=>{
  const sales = [
    ...otherSales, sale('T4','tg',22.8,12), sale('T5','telegram',23.1,49),
    sale('T4','tg',22.8,60), sale('T6','tg',.1,3), sale('O2','onchain',22.6,15),
  ];
  const result = recommendPurchase(sales,input);
  assert.equal(result.price,23.18);
  assert.equal(result.tier,2);
  assert.equal(result.days,2);
  assert.equal(result.week,2);
  assert.equal(result.atCap,2);
  assert.equal(result.routes[0].venue,'telegram');
  assert.equal(result.routes[0].exit,25.9);
  assert.ok(result.routes[0].net>=1.5);
});

test('distinct serials and elapsed time matter, and demand from other venues cannot validate the entry',()=>{
  const repeat = recommendPurchase([...otherSales,sale('T4','tg',22.8,8),sale('T4','tg',22.8,55)],input);
  assert.equal(repeat.tier,1);
  assert.equal(repeat.week,1);
  const batch = recommendPurchase([...otherSales,sale('T4','tg',22.8,16),sale('T5','tg',23,20)],input);
  assert.equal(batch.tier,1);
  const otherVenue = recommendPurchase([...otherSales,sale('P1','portals',22.8,8),sale('P2','portals',23,55)],input);
  assert.equal(otherVenue.atCap,2);
  assert.equal(otherVenue.tier,0);
  assert.equal(otherVenue.price,input.cap);
  const ranked=rankResearch([{collection:'Busy',model:'P',ceiling:24,evidence:otherVenue,history:{day:{count:33},week:{count:300}}},
    {collection:'Tradable',model:'T',ceiling:23.18,evidence:repeat,history:{day:{count:3},week:{count:9}}}],2);
  assert.equal(ranked[0].collection,'Tradable');
});

test('discovery can find an affordable exact model between days of trading',()=>{
  const combo = (model, low, age, backdrop='Black') => ({
    model, backdrop, day:{count:0,q1:null}, week:{count:9,q1:55},
    discovery:{low,latest:Date.now()-age*3600000},
  });
  const result=researchCandidates([{runId:'new',collection:'Gift',combinations:[
    combo('Recent with affordable entries',44,40), combo('Entirely over balance',50,40),
    combo('Stale',44,100), combo('Not Black',44,10,'White'),
  ]}],50,'new',[]);
  assert.deepEqual(result.map(row=>row.model),['Recent with affordable entries']);
});
