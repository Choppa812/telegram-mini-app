import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateValue, giftSerial } from './value-strategy.js';

const now=Date.parse('2026-12-13T16:30:00Z');
const variant={collection:'Example',model:'Winter',backdrop:'Black'};
const sale=(id,hours,price=50,market='portals',other={})=>({
  _id:String(id),slug:'Example-'+id,market,collectionName:'Example',modelName:'Winter',
  backdropName:'Black',normalizedPrice:price,soldAt:new Date(now-hours*3600000).toISOString(),...other,
});
const book=(market='portals',floor=50,distinctNearFloor=3)=>({market,floor,distinctNearFloor});
const fixture=(sales,books=[book()])=>({...variant,now,sales,balance:100,cap:70,historyDays:7,
  peerMedians:[35,40,45],market:{ok:true,...variant,rows:books}});
const sequence=hours=>[
  sale(1,2,50,'tg'),sale(2,10,50,'telegram'),sale(3,46,45),sale(4,70,46),
  ...hours.map((h,i)=>sale(i+5,h)),
];
const after=sequence([25,29,34,40,45]);
const before=sequence([71,90,110,130,150]);

test('only later sales on the same venue support distinct entries, independently for 24h and 72h',()=>{
  const good=evaluateValue(fixture(after,[book(),book('tg'),book('mrkt'),book('onchain')]));
  const weak=evaluateValue(fixture(before));
  assert.deepEqual(good.offers.map(o=>o.market),['portals']);
  const offer=good.offers[0];
  assert.deepEqual([offer.day,offer.week,offer.routeWeek,offer.entries,offer.hits24,offer.hits72],[2,9,7,2,1,2]);
  assert.equal(offer.estimatedFees,true);
  assert.equal(offer.price,46.10);
  assert.equal(weak.offers.length,0);
  assert.equal(weak.watch[0].price,offer.price);
  assert.equal(weak.watch[0].hits72,0);
  assert.equal(weak.reason,'NO_REPEATED_FOLLOW_THROUGH');
  // Two cheap transactions and a single later exit cannot count as two pairs.
  const one=evaluateValue(fixture(sequence([30,80,100,120,150])));
  assert.equal(one.watch[0].hits72,1);
  assert.ok(!one.offers.length);
  const expired=evaluateValue(fixture([
    ...after.slice(0,2),sale(3,122,45),sale(4,150,46),...after.slice(4),
  ]));
  assert.equal(expired.watch[0].hits72,0);
});

test('an isolated bargain does not set the sale value, but corroborated weakness suppresses a bid',()=>{
  const sample=prices=>prices.map((p,i)=>sale(i+1,i*10,p));
  const scenario=prices=>evaluateValue(fixture(sample([...prices,...Array(9).fill(40)]),[book('portals',41)]));
  const ordinary=scenario([40,40,41]);
  const bargain=scenario([34,40,41]);
  assert.equal(ordinary.watch[0].price,36.60);
  assert.equal(bargain.watch[0].price,ordinary.watch[0].price);
  assert.equal(bargain.watch[0].fair,40);
  assert.equal(bargain.watch[0].entries,1);
  assert.equal(bargain.watch[0].hits72,0);
  assert.equal(scenario([32,34,41]).watch.length,0);
  assert.equal(scenario([32,34,41]).offers.length,0);
});

test('the 2/8 screen requires unique known instances of the exact model and Black background',()=>{
  assert.equal(giftSerial({slug:'  GiftX  '}),'giftx');
  assert.equal(giftSerial({giftNumber:'0005'}),'serial:5');
  assert.equal(giftSerial({_id:'transaction'}),null);
  const repeat=after.map(row=>({...row,slug:'Example-1'}));
  repeat.push(sale(22,5,50,'portals',{slug:null,number:1}));
  const rejected=evaluateValue(fixture(repeat));
  assert.equal(rejected.week,1);
  assert.equal(rejected.reason,'INSUFFICIENT_UNIQUE_SALES');
  assert.deepEqual(rejected.watch,[]);
  assert.equal(evaluateValue(fixture(after.map(row=>({...row,slug:null})))).reason,'MISSING_SERIALS');
  const invalid=[
    sale(10,4,50,'portals',{backdropName:'Onyx Black'}),sale(11,4,50,'mrkt',{modelName:'Summer'}),
    sale(12,4,50,'mrkt',{collectionName:'Different'}),sale(13,10,50,'tonnel'),sale(14,-2),
    sale(15,9,50,'mrkt',{currency:'stars'}),sale(16,820),sale(17,9,.01),sale(18,9,130),
    sale(19,5,50,'onchain'),
  ];
  assert.equal(evaluateValue(fixture([...after,...invalid])).week,9);
  assert.equal(evaluateValue(fixture(after.slice(1))).reason,'INSUFFICIENT_UNIQUE_SALES');
  assert.equal(evaluateValue({...fixture(after),backdrop:'Onyx Black'}).reason,'INVALID_VARIANT');
  assert.equal(evaluateValue({...fixture(after),historyDays:5}).reason,'EXACT_SALES_UNAVAILABLE');
  assert.equal(evaluateValue(fixture(after,[book(),{market:'tg',error:'TIMEOUT'}])).reason,'EXACT_MARKET_UNAVAILABLE');
});

test('each buy venue has its own costs, constraints and price, with no transfer of evidence across venues',()=>{
  const both=[...after,...after.slice(2).map((s,i)=>({...s,_id:'alt'+i,slug:'Example-'+(20+i),market:'tg'}))];
  const input=fixture(both,[book(),book('tg',52),book('onchain',12)]);
  const output=evaluateValue({...input,fees:{telegram:{buyFee:.03,sellFee:.02,transfer:.05,delayHours:1}}});
  const tg=output.offers.find(row=>row.market==='telegram');
  const portals=output.offers.find(row=>row.market==='portals');
  assert.equal(output.offers.length,2);
  assert.ok(tg.price<portals.price&&tg.net>=1.5);
  assert.equal(tg.estimatedFees,false);
  assert.equal(portals.estimatedFees,true);
  assert.equal(tg.transfer,.05);
  const restricted=evaluateValue({...input,fees:{telegram:{blocked:true},portals:{delayHours:72}}});
  assert.deepEqual([restricted.offers,restricted.watch],[[],[]]);
  const delayed=evaluateValue({...input,fees:{telegram:{delayHours:48},portals:{transfer:-1}}});
  assert.equal(delayed.offers.length,0);
  assert.equal(delayed.watch[0].market,'telegram');
  assert.equal(delayed.watch[0].hits72,1);
  const capped=evaluateValue({...input,cap:42});
  assert.ok(capped.watch.length===2&&capped.watch.every(o=>o.price===42));
  const unrealistic=evaluateValue({...input,cap:26});
  assert.ok(unrealistic.watch[0].net>capped.watch[0].net&&unrealistic.watch[0].score<capped.watch[0].score);
  const limited=evaluateValue({...input,balance:41.21});
  assert.ok(limited.watch.length===2&&limited.watch.every(o=>o.price===40&&o.price*(1+o.buyFee)<=41.21));
  const reserved=evaluateValue({...input,balance:41.45,fees:{portals:{transfer:.25,buyFee:.01},telegram:{blocked:true}}});
  assert.equal(reserved.watch[0].price,40);
  assert.equal(evaluateValue({...input,balance:9}).watch.length,0);
  assert.equal(evaluateValue({...input,cap:24.99}).watch.length,0);
});

test('history accepts slug-style collection names while still requiring the exact model and Black',()=>{
  const input=fixture(after.map(s=>({...s,collectionName:'BDayCandle'})));
  input.collection='B-Day Candle';
  input.market.collection='bdaycandle';
  assert.equal(evaluateValue(input).offers.length,1);
  assert.equal(evaluateValue({...input,model:'winter',market:{...input.market,model:'winter'}}).offers.length,0);
  const replaced={...input,collection:'B-Day Candle Red',market:{...input.market,collection:'BDayCandleRed'}};
  assert.equal(evaluateValue(replaced).reason,'INSUFFICIENT_UNIQUE_SALES');
});

test('peer premium, documented rarity, offer competition and history are separate from the bid',()=>{
  const base=evaluateValue(fixture(after)).offers[0];
  assert.equal(base.premium,.25);
  assert.equal(base.median14,null);
  assert.equal(base.median30,null);
  const noPeers=evaluateValue({...fixture(after),peerMedians:[10]}).offers[0];
  assert.equal(noPeers.premium,null);
  assert.ok(noPeers.score<base.score);
  const rare=evaluateValue({...fixture(after),modelSupply:500}).offers[0];
  const common=evaluateValue({...fixture(after),modelSupply:50000}).offers[0];
  assert.ok(rare.score>common.score&&rare.price===common.price);
  const crowded=evaluateValue(fixture(after,[book('portals',50,10)])).offers[0];
  assert.ok(crowded.score<base.score&&crowded.price===base.price);
  const older=[180,200,220,440,460,480].map((h,i)=>sale(45+i,h,50));
  const long=evaluateValue({...fixture([...after,...older]),historyDays:30}).offers[0];
  assert.deepEqual([long.median7,long.median14,long.median30],[50,50,50]);
  const fall=Array.from({length:10},(_,i)=>sale(80+i,180+i*10,60));
  const declined=evaluateValue({...fixture([...after,...fall]),historyDays:30});
  assert.deepEqual([declined.offers,declined.watch],[[],[]]);
  const crash=fall.map(row=>({...row,normalizedPrice:110}));
  const severe=evaluateValue({...fixture([...after,...crash]),historyDays:30});
  assert.deepEqual([severe.offers,severe.watch],[[],[]]);
});
