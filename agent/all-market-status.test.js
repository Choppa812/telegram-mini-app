import test from 'node:test';
import assert from 'node:assert/strict';
import {applyStatus,matchesPlan} from './apply-status.js';
import {positionsText,readPositions} from './planning.js';
import {limitSales} from './limit-value.js';
import {ALL_BUY_MARKETS,allBuySwitches,knownBuySwitches,sameBuySwitches,supportsVenue,supportsBidVenue,
 venueFlags,venueLabel,matchesVenue,valueDetail,venueCosts} from './value-policy.js';

const flags={autobuyTg:true,autobuyPortals:true,autobuyMrkt:true,autobuyTonnel:false};
const row={slot:1,subscriptionId:'a',collection:'Gift',model:'One',backdrop:'Black',
 venue:'all',ceiling:20,partial:true,partialPrice:19,partialFlags:flags};
const slot={_id:'a',collectionName:'Gift',modelNames:['One'],backdropNames:['Black'],
 portalsAutobuy:true,portalsAutobuyQuantity:1,portalsAutobuyMaxPrice:19,...flags};
const flags4={...flags,autobuyOnchain:true};
const row4={...row,venue:'all4',partialFlags:flags4};
const slot4={...slot,...flags4};

test('all and all4 are bid scopes, never sources of sales',()=>{
 for(const scope of ['all','all4']){
  assert.equal(supportsBidVenue(scope),true);
  assert.equal(supportsVenue(scope),false);
 }
 assert.deepEqual(venueFlags('all'),flags);
 assert.deepEqual(venueFlags('all4'),flags4);
 assert.equal(ALL_BUY_MARKETS.onchain,'autobuyOnchain');
 assert.equal(venueLabel('onchain'),'Marketapp (Onchain)');
 assert.deepEqual(venueCosts('{"onchain":{"transfer":0.4}}'),{onchain:{transfer:.4}});
 assert.throws(()=>venueCosts('{"onchain":{"buyFee":1}}'),/INVALID_MARKET_COST/);
 const now=Date.now();
 const markets=['telegram','portals','mrkt','all','tonnel','onchain','getgems','unknown','all4'];
 const sales=markets.map((market,i)=>({market,number:i+1,soldAt:new Date(now).toISOString(),normalizedPrice:23}));
 assert.deepEqual(limitSales(row,sales,now).map(s=>s.market),['telegram','portals','mrkt']);
 assert.deepEqual(limitSales(row,sales,now,7,true).map(s=>s.market),['telegram','portals','mrkt','onchain']);
 for(const name of ['tonnel','getgems','unknown'])assert.equal(supportsBidVenue(name),false);
 for(const name of markets.slice(0,3)){
  assert.equal(supportsVenue(name),true);
  assert.equal(supportsBidVenue(name),true);
  assert.equal(matchesVenue(flags,name),false);
  assert.equal(matchesVenue(venueFlags(name),name),true);
  assert.equal(matchesVenue(venueFlags(name),'all'),false);
 }
});

test('four-market confirmations require explicit true on all four and reject extra switches',()=>{
 assert.equal(matchesPlan(slot4,row4),true);
 assert.equal(matchesPlan({...slot4,autobuyTonnel:true},row4),true);
 assert.equal(matchesPlan(slot,row4),false);
 assert.equal(matchesPlan(slot4,row),false);
 assert.equal(matchesPlan(slot4,{...row4,partialFlags:flags}),false);
 assert.deepEqual(allBuySwitches,['autobuyTg','autobuyPortals','autobuyMrkt','autobuyOnchain']);
 for(const key of allBuySwitches){
  for(const value of [false,null,1,'true',undefined]){
   assert.equal(matchesPlan({...slot4,[key]:value},row4),false);
   assert.equal(matchesPlan(slot4,{...row4,partialFlags:{...flags4,[key]:value}}),false);
  }
 }
 for(const value of [true,false,'true',null]){
  assert.equal(knownBuySwitches({...slot4,autobuyNew:value}),false);
  assert.equal(matchesPlan({...slot4,autobuyNew:value},row4),false);
 }
 for(const change of [{portalsAutobuy:false},{portalsAutobuyMaxPrice:20},{portalsAutobuyQuantity:4}]){
  assert.equal(matchesPlan({...slot4,...change},row4),false);
 }
});

test('older approvals retain three switches and never silently acquire Marketapp',()=>{
 assert.equal(matchesPlan(slot,row),true);
 assert.equal(matchesPlan({...slot,autobuyOnchain:false},row),true);
 assert.equal(sameBuySwitches(flags,{...flags,autobuyOnchain:false}),true);
 assert.equal(sameBuySwitches(slot4,flags),false);
 assert.equal(matchesPlan({...slot,autobuyTonnel:true},row),true);
 const {autobuyTonnel,...noEcho}=slot;
 assert.equal(matchesPlan(noEcho,row),true);
 for(const key of ['autobuyTg','autobuyPortals','autobuyMrkt']){
  for(const value of [false,null,1,'true',undefined])assert.equal(matchesPlan({...slot,[key]:value},row),false);
  assert.equal(matchesPlan(slot,{...row,partialFlags:{...flags,[key]:false}}),false);
 }
 for(const change of [{autobuyTonnel:'true'},{autobuyOnchain:true},{autobuyNew:true},
  {portalsAutobuy:false},{portalsAutobuyQuantity:3},{portalsAutobuyMaxPrice:18},{portalsAutobuyMaxPrice:21},
  {modelNames:['One','Two']},{backdropNames:['Blue']},{symbolNames:['Sun']},{numberPattern:'123'}]){
  assert.equal(matchesPlan({...slot,...change},row),false);
 }
});

test('status separates the shared-price plan from the venue switches actually returned by the API',async()=>{
 const legacy={...row,slot:4,subscriptionId:'d',venue:'mrkt',partialFlags:venueFlags('mrkt')};
 const rows=[row4,{...row4,slot:2,subscriptionId:'b'},{...row4,slot:3,subscriptionId:'c'},legacy,
  {...row,slot:5,subscriptionId:'e'}];
 const plan={rows,status:'completed',index:5};
 const data=[{...slot4,autobuyTonnel:true},{...slot4,_id:'b',autobuyPortals:false},
  {...slot,_id:'c'},{...slot,_id:'d',...legacy.partialFlags},{...slot,_id:'e'},
  {...slot4,_id:'manual'},{...slot4,_id:'other',autobuyNew:true}];
 const text=await applyStatus({store:{getActiveResearchPlan:async()=>plan},reader:async path=>{
  assert.equal(path,'/user/subscriptions');
  return {ok:true,data};
 }});
 assert.match(text,/активных 3\/5/);
 assert.match(text,/По всему аккаунту на всех четырёх площадках включено 2\/7/);
 assert.match(text,/Telegram, Portals, MRKT и Marketapp \(Onchain\).*1\/3/);
 assert.match(text,/Прежний план на три площадки .*1\/1/);
 assert.match(text,/Лимит включает комиссию покупки и доставку/);
 assert.match(text,/Включены с другими настройками — №2, 3/);
 assert.match(text,/2\. Gift .*площадки по API — Telegram, MRKT, Marketapp \(Onchain\)/);
 assert.match(text,/3\. Gift .*нет данных по Marketapp \(Onchain\)/);
 assert.match(text,/4\. Gift .*MRKT.*19\.00 TON × 1/);
 assert.match(text,/Устаревший флаг Tonnel не учитывается/);
 assert.doesNotMatch(text,/Автопокупка там недоступна/);
});

test('position overview reads selected venues independently of the global switch',async()=>{
 const data=[slot4,{...slot,_id:'b'},{...slot4,_id:'c',autobuyNew:true},
  {...slot4,_id:'d',portalsAutobuy:false}];
 const result=await readPositions('test',async(url,options)=>{
  assert.equal(options.method,'GET');
  return {ok:true,status:200,json:async()=>url.pathname.endsWith('/subscriptions')?data:{isAutobuyEnabled:false}};
 });
 assert.equal(result.writesPerformed,0);
 assert.deepEqual(result.rows[0].markets,['Telegram','Portals','MRKT','Marketapp (Onchain)']);
 assert.equal(result.rows[0].allMarkets,true);
 assert.equal(result.rows[1].fourOn,false);
 const text=positionsText(result);
 assert.match(text,/глобальный автобай выкл/);
 assert.match(text,/все четыре площадки .*1\/3/);
 assert.match(text,/только три площадки .*№2/);
 assert.equal(result.rows[2].allMarkets,false);
 assert.equal(result.rows[2].fourOn,true);
 assert.match(text,/Дополнительные настройки · №3/);
 assert.match(text,/Gift \/ One \/ Black .*19\.00 TON × 1 \[Telegram, Portals, MRKT, Marketapp \(Onchain\)\]/);
 assert.match(text,/autobuyNew включён/);
});

test('shared quote explains one price and pooled observations without claiming historical fills',()=>{
 const text=valueDetail({market:'all4',mode:'limit',watch:true,price:19,allIn:true,itemPrice:18.1,exit:22,day:2,week:12,net:1.99,
  median7:22,askCount:5,askMedian:23});
 assert.ok(text.includes(venueLabel('all4')));
 assert.match(text,/единый лимит 19\.00 TON × 1/);
 assert.match(text,/Комиссия покупки и доставка уже включены в лимит/);
 assert.match(text,/Расчётная цена самого подарка — до 18\.10 TON/);
 assert.match(text,/за сутки — 2, за неделю — 12/);
 assert.match(text,/Медиана продаж за неделю 22\.00 TON.*экземпляров — 5.*23\.00 TON/);
 assert.match(text,/после расходов 1\.99 TON/);
 assert.doesNotMatch(text,/undefined|NaN|резерв|последующий спрос|ставке или дешевле/i);
});
