import test from 'node:test';
import assert from 'node:assert/strict';
import {applyStatus,matchesPlan} from './apply-status.js';
import {positionsText,readPositions} from './planning.js';
import {limitSales} from './limit-value.js';
import {supportsVenue,supportsBidVenue,venueFlags,venueLabel,matchesVenue,valueDetail} from './value-policy.js';

const flags={autobuyTg:true,autobuyPortals:true,autobuyMrkt:true,autobuyTonnel:false};
const row={slot:1,subscriptionId:'a',collection:'Gift',model:'One',backdrop:'Black',
 venue:'all',ceiling:20,partial:true,partialPrice:19,partialFlags:flags};
const slot={_id:'a',collectionName:'Gift',modelNames:['One'],backdropNames:['Black'],
 portalsAutobuy:true,portalsAutobuyQuantity:1,portalsAutobuyMaxPrice:19,...flags};

test('all is a bid scope only, never a fourth exchange or a reported sale',()=>{
 assert.equal(supportsBidVenue('all'),true);
 assert.equal(supportsVenue('all'),false);
 assert.deepEqual(venueFlags('all'),flags);
 const now=Date.now();
 const markets=['telegram','portals','mrkt','all','tonnel','onchain','getgems','unknown'];
 const sales=markets.map((market,i)=>({market,number:i+1,soldAt:new Date(now).toISOString(),normalizedPrice:23}));
 assert.deepEqual(limitSales(row,sales,now).map(s=>s.market),['telegram','portals','mrkt']);
 assert.deepEqual(limitSales(row,sales,now,7,true).map(s=>s.market),['telegram','portals','mrkt','onchain']);
 for(const name of markets.slice(4))assert.equal(supportsBidVenue(name),false);
 for(const name of markets.slice(0,3)){
  assert.equal(supportsVenue(name),true);
  assert.equal(supportsBidVenue(name),true);
  assert.equal(matchesVenue(flags,name),false);
  assert.equal(matchesVenue(venueFlags(name),name),true);
  assert.equal(matchesVenue(venueFlags(name),'all'),false);
 }
});

test('a shared cap requires all three live switches, one gift, and the verified price',()=>{
 assert.equal(matchesPlan(slot,row),true);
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
 const rows=[row,{...row,slot:2,subscriptionId:'b'},{...row,slot:3,subscriptionId:'c'},legacy];
 const plan={rows,status:'completed',index:4};
 const data=[{...slot,autobuyTonnel:true},{...slot,_id:'b',autobuyPortals:false},
  {...slot,_id:'c',autobuyTg:undefined},{...slot,_id:'d',...legacy.partialFlags}];
 const text=await applyStatus({store:{getActiveResearchPlan:async()=>plan},reader:async path=>{
  assert.equal(path,'/user/subscriptions');
  return {ok:true,data};
 }});
 assert.match(text,/активных 2\/4/);
 assert.match(text,/Telegram, Portals и MRKT.*1\/3/);
 assert.match(text,/Включены с другими настройками — №2, 3/);
 assert.match(text,/2\. Gift .*площадки по API — Telegram, MRKT/);
 assert.match(text,/3\. Gift .*нет данных по Telegram/);
 assert.match(text,/4\. Gift .*MRKT.*19\.00 TON × 1/);
 assert.match(text,/Устаревший флаг Tonnel не учитывается/);
 assert.match(text,/Onchain используется для анализа продаж и предложений\. Автопокупка там недоступна/);
});

test('position overview reads selected venues independently of the global switch',async()=>{
 const data=[slot,{...slot,_id:'b',autobuyMrkt:false},{...slot,_id:'c',autobuyNew:true},
  {...slot,_id:'d',portalsAutobuy:false}];
 const result=await readPositions('test',async(url,options)=>{
  assert.equal(options.method,'GET');
  return {ok:true,status:200,json:async()=>url.pathname.endsWith('/subscriptions')?data:{isAutobuyEnabled:false}};
 });
 assert.equal(result.writesPerformed,0);
 assert.deepEqual(result.rows[0].markets,['Telegram','Portals','MRKT']);
 const text=positionsText(result);
 assert.match(text,/глобальный автобай выкл/);
 assert.match(text,/все три площадки .*2\/3/);
 assert.equal(result.rows[2].allMarkets,false);
 assert.equal(result.rows[2].threeOn,true);
 assert.match(text,/Дополнительные настройки · №3/);
 assert.match(text,/Gift \/ One \/ Black .*19\.00 TON × 1 \[Telegram, Portals, MRKT\]/);
 assert.match(text,/autobuyNew включён/);
});

test('shared quote explains one price and pooled observations without claiming historical fills',()=>{
 const text=valueDetail({market:'all',mode:'limit',watch:true,price:19,exit:22,day:2,week:12,net:1.99,
  median7:22,askCount:5,askMedian:23});
 assert.ok(text.includes(venueLabel('all')));
 assert.match(text,/единый лимит 19\.00 TON × 1/);
 assert.match(text,/за сутки — 2, за неделю — 12/);
 assert.match(text,/Медиана продаж за неделю 22\.00 TON.*экземпляров — 5.*23\.00 TON/);
 assert.match(text,/после расходов 1\.99 TON/);
 assert.doesNotMatch(text,/undefined|NaN|резерв|последующий спрос|ставке или дешевле/i);
});
