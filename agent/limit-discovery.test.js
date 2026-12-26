import test from 'node:test';
import assert from 'node:assert/strict';
import {scanCatalog} from './catalog-scan.js';
import {limitCandidates,limitEvidence} from './limit-discovery.js';

const now=Date.parse('2026-12-22T13:00:00Z');
const target={collection:'B-Day Candle',model:'Sapphire',backdrop:'Black'};
const sale=(number,hours,market='tg',extra={})=>({
  _id:String(number),number,market,soldAt:new Date(now-hours*3600000).toISOString(),
  normalizedPrice:20,collectionName:'BDayCandle',modelName:target.model,backdropName:'Black',...extra,
});
const three=[sale(1,72),sale(2,90,'Telegram'),sale(3,168,'mrkt')];
const combination=(sales,model=target.model)=>({model,backdrop:'Black',limitEvidence:
  limitEvidence({...target,model},sales.map(s=>({...s,modelName:model})),now)});
const row=(...combinations)=>({collection:target.collection,complete:true,combinations});
const matches=(sales,balance=100,fees)=>limitCandidates(row(combination(sales)),balance,now,fees);

test('three independent Black serials can qualify without a sale today, but two on one venue are essential',()=>{
  assert.equal(matches(three).length,1);
  assert.equal(matches(three.slice(0,2)).length,0);
  assert.equal(matches([three[0],sale(2,90,'portals'),three[2]]).length,0);
  assert.equal(matches([three[0],sale(2,89.9),three[2]]).length,0);
  assert.equal(matches([sale(1,72.1),sale(2,91),sale(3,1,'mrkt')]).length,0);
  assert.equal(matches([three[0],three[1],sale(3,168.1)]).length,0);
  assert.equal(matches([three[0],three[1],sale(3,-1)]).length,0);
});

test('repeated gifts, unidentified or out-of-scope sales cannot establish demand',()=>{
  for(const s of [
    sale(3,12,'mrkt',{slug:'BDayCandle-0002',number:undefined}),sale(3,12,'mrkt',{number:undefined}),
    sale(3,12,'onchain'),sale(3,12,'tonnel'),sale(3,12,'mrkt',{_id:'1'}),
    sale(3,12,'mrkt',{currency:'stars'}),sale(3,12,'mrkt',{collectionName:'Other'}),
    sale(3,12,'mrkt',{backdropName:'Onyx Black'}),
  ])assert.deepEqual(matches([three[0],three[1],s]),[]);
  assert.deepEqual(limitEvidence(target,[three[0],three[1],sale(3,12,'mrkt',{modelName:'Other'})],now),[]);
  // A later trade of #1 moved it out of the only qualifying venue.
  assert.deepEqual(matches([...three,sale(1,6,'portals',{_id:'resale'})]),[]);
});

test('discovery considers a feasible lower bid while reserving fees and transfer',()=>{
  assert.equal(matches(three,15.45).length,1);
  assert.deepEqual(matches(three,15.449),[]);
  assert.deepEqual(matches(three,15.45,{telegram:{buyFee:.04}}),[]);
  assert.deepEqual(matches(three,15.45,{telegram:{transfer:.01}}),[]);
  assert.deepEqual(matches(three,100,{telegram:{blocked:true}}),[]);
  assert.equal(matches([sale(1,2),sale(2,20),sale(3,28,'tg',{normalizedPrice:12})],12.36).length,1);
  assert.deepEqual(matches(three,NaN),[]);
});

test('discovery returns only research names, prefers deeper recent demand and keeps more than 160 models',()=>{
  const many=Array.from({length:170},(_,i)=>combination(three,'Model '+i));
  const stronger=combination([...three,sale(4,1),sale(5,3)]);
  const input=row(...many,stronger,stronger);
  const before=structuredClone(input);
  const result=limitCandidates(input,100,now);
  assert.deepEqual(input,before);
  assert.equal(result.length,171);
  assert.deepEqual(result[0],{...target,limitPriority:result[0].limitPriority});
  assert.ok(result[0].limitPriority>result[1].limitPriority);
  assert.deepEqual(limitCandidates({...input,complete:false},100,now),[]);
  assert.deepEqual(limitCandidates(row({...stronger,backdrop:'Onyx Black'}),100,now),[]);
  assert.deepEqual(limitCandidates(row({...stronger,limitEvidence:undefined,distinctWeek:99}),100,now),[]);
});

test('catalog evidence is opt-in and cannot come from an incomplete page or ordinary counts',async()=>{
  const options={historyOnly:true,backdrop:'Black',now,pause:async()=>{},
    fetcher:async url=>({ok:true,json:async()=>url.pathname.endsWith('/gift/collections')
      ?[{name:target.collection}]:{content:three}})};
  const plain=await scanCatalog('test',options);
  assert.ok(!('limitEvidence' in plain.collections[0].combinations[0]));
  const full=await scanCatalog('test',{...options,limitDiscovery:true});
  assert.equal(limitCandidates(full.collections[0],16,now).length,1);
  assert.equal(full.writesPerformed,0);
  const partial=await scanCatalog('test',{...options,limitDiscovery:true,maxPages:1,
    fetcher:async url=>({ok:true,json:async()=>url.pathname.endsWith('/gift/collections')
      ?[{name:target.collection}]:{content:Array.from({length:20},(_,i)=>sale(i+1,i))}})});
  assert.equal(partial.collections[0].complete,false);
  assert.deepEqual(limitCandidates(partial.collections[0],100,now),[]);
});
