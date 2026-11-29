import test from 'node:test';
import assert from 'node:assert/strict';
import {countBuyChances,processBuyChances,startBuyChances} from './buy-chances.js';
import {compareBids} from './opportunities.js';
import {captureMarketObservation,observationText} from './market-observations.js';

test('a tighter trial needs multiple extra sales, corroborated prices and depth across venues',()=>{
 const now=Date.parse('2026-11-29T19:00:00Z');
 const prices=[17.8,18,20,20,20,20,20,20,20,20];
 const sales=prices.map((normalizedPrice,index)=>({_id:String(index),market:index%2?'mrkt':'portals',
  normalizedPrice,soldAt:new Date(now-index*3600000).toISOString()}));
 sales.push({...sales[0],_id:'extreme',normalizedPrice:.5}, {...sales[0]});
 const history={day:{count:10,q1:20},week:{count:10,q1:20}};
 const market={ok:true,rows:['tg','mrkt','portals','tonnel','onchain'].map(market=>({market,floor:21,distinctNearFloor:2}))};
 const input={now,markets:['mrkt','portals'],cap:17.57,current:17,balance:50,history,market};
 const result=compareBids(sales,input);
 assert.equal(result.standard.week,0);
 assert.equal(result.suspicious,1);
 assert.equal(result.trial?.price,18.05);
 assert.equal(result.trial.week,2);
 assert.ok(result.trial.net>=1);
 assert.equal(compareBids(sales,{...input,markets:['mrkt']}).trial,undefined);
 assert.equal(compareBids(sales,{...input,market:{...market,ok:false}}).trial,undefined);
 assert.equal(compareBids(sales,{...input,market:{...market,rows:market.rows.map(row=>({...row,distinctNearFloor:1}))}}).trial,undefined);
});

test('journal compares current balance and bid and labels observations without inventing buy outcomes',async()=>{
 const offers=[13,14,15].map((price,index)=>({slug:'Gift-'+index,price}));
 const market={collection:'Gift',model:'Model',backdrop:'Black',rows:[{market:'tg',observedAt:123,listings:offers},{market:'onchain',listings:offers}]};
 const sub={_id:'id',collectionName:'Gift',modelNames:['Model'],backdropNames:['Black'],portalsAutobuy:true,
  portalsAutobuyMaxPrice:14,portalsAutobuyQuantity:1,autobuyTg:true};
 const reader=async path=>({ok:true,data:path==='/user/me'?{tonBalance:14,isAutobuyEnabled:true}:[sub]});
 let stored;
 const snapshot=await captureMarketObservation({slotId:'id',runId:'run',reader,market,key:'test',
  store:{saveMarketObservation:async(id,snapshot)=>{assert.equal(id,'run');stored=snapshot;}}});
 assert.equal(snapshot,stored);
 assert.deepEqual(snapshot.observations.map(row=>row.reason),['eligible','balance','limit']);
 const report=observationText([snapshot,snapshot]).join('\n');
 assert.match(report,/Объявлений в выборке 3/);
 assert.match(report,/Gift-0 · telegram: 13.00 TON/);
 assert.match(report,/Выше ставки 1/);
});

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
