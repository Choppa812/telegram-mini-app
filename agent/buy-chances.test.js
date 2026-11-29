import test from 'node:test';
import assert from 'node:assert/strict';
import {countBuyChances,processBuyChances,startBuyChances} from './buy-chances.js';

test('counts only enabled markets and separates under-limit sales from affordability',()=>{
 const now=Date.parse('2026-11-29T20:00:00Z');
 const sale=(_id,market,price,hours)=>({_id,market,normalizedPrice:price,soldAt:new Date(now-hours*3600000).toISOString()});
 const sales=[sale('a','tg',10,1),sale('a','telegram',10,1),sale('b','mrkt',11,2),
  sale('c','portals',8,3),sale('d','onchain',7,4),sale('e','mrkt',12,25),sale('f','mrkt',10,180)];
 assert.deepEqual(countBuyChances(sales,{now,markets:['telegram','mrkt'],limit:11,balance:10.30}),{
  day:{market:2,underLimit:2,affordable:1},week:{market:3,underLimit:2,affordable:1},min:10,
 });
});

test('audit enqueues once, processes actual slots and reports incomplete data without writing orders',async()=>{
 const now=Date.parse('2026-11-29T20:00:00Z'),queued=[],sent=[];
 let run;
 const store={acquireChancesLease:async()=>'lease',releaseChancesLease:async()=>{},
  getChancesRun:async()=>run,saveChancesRun:async record=>{run=record;}};
 const slots=[{collectionName:'Gift',modelNames:['Model'],backdropNames:['Black'],portalsAutobuy:true,portalsAutobuyQuantity:1,portalsAutobuyMaxPrice:22,autobuyMrkt:true},{}];
 const reader=async path=>({ok:true,data:path==='/user/me'?{tonBalance:30,isAutobuyEnabled:true}:slots});
 const enqueue=async(topic,message)=>queued.push(message);
 const send=async text=>sent.push(text);
 assert.match(await startBuyChances({store,key:'test',enqueue,reader,now}),/0\/2/);
 const deps={store,key:'test',enqueue,send,readSales:async()=>({ok:true,complete:false,sales:[]})};
 await processBuyChances(queued[0],deps);
 await processBuyChances(queued[1],deps);
 await processBuyChances(queued[1],deps);
 assert.equal(sent.length,1);
 assert.match(sent[0],/история неполная/);
 assert.match(sent[0],/пустой слот/);
});
