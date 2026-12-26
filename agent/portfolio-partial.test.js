import test from 'node:test';
import assert from 'node:assert/strict';
import {applyPortfolio,applyPortfolioSlot} from './portfolio.js';
import {partialSlotSnapshot} from './partial-plan.js';
import {venueFlags} from './value-policy.js';

const id=n=>n.toString(16).padStart(24,'0');
const none={autobuyPortals:false,autobuyMrkt:false,autobuyTg:false,autobuyTonnel:false};
const both={allowManualActivation:true,allowApprovedReplacement:true};
function fixture({live=false,legacy=false,collection='Sample'}={}){
  const flags=legacy?{...venueFlags('portals'),autobuyMrkt:true}:venueFlags('portals');
  const desired={collectionName:collection,modelNames:['Winter'],backdropNames:['Black']};
  const liveSlot={...desired,portalsAutobuy:true,portalsAutobuyQuantity:1,portalsAutobuyMaxPrice:40,...flags};
  const target={_id:id(2),subscriptionName:'Manual',symbolNames:[],...(live?liveSlot:
    {collectionName:'Other',modelNames:[],backdropNames:[],portalsAutobuy:false,portalsAutobuyQuantity:0,
     portalsAutobuyMaxPrice:null,...none})};
  const plan={partial:true,subscriptionId:target._id,slot:2,collection,model:'Winter',backdrop:'Black',
    original:target.collectionName,manualActivation:true,ceiling:44,minWeek:8,minDay:2,
    partialFlags:flags,replaces:partialSlotSnapshot(target),
    ...(live?{preserveExisting:true,partialPrice:40}:{}),
    ...(legacy?{pricing:'competitive'}:{pricing:'value',venue:'portals',allowWatch:true})};
  const state={slots:[{_id:id(1),collectionName:'Other',portalsAutobuy:false},target],balance:100,weak:false,guards:0,reads:0};
  const writes=[];
  const reply=data=>({ok:true,status:200,json:async()=>structuredClone(data)});
  const fetcher=async(url,request)=>{
    const path=new URL(url).pathname;
    if(path.endsWith('/user/subscriptions')){
      state.reads++;
      if(state.reads===2)state.beforeSecond?.();
      if(state.reads===3)state.beforeVerification?.();
      return reply(state.slots);
    }
    if(path.endsWith('/user/me'))return reply({tonBalance:state.balance,isAutobuyEnabled:true});
    assert.equal(request.method,'PUT');
    assert.ok(path.endsWith('/update-subscription/'+target._id));
    const body=JSON.parse(request.body);
    Object.assign(target,body);writes.push(body);
    return reply(null);
  };
  const sales=[1,3,28,30,39,50,59,61,72].map((h,i)=>({
    number:i+1,market:'portals',normalizedPrice:50,soldAt:new Date(Date.now()-h*3600000).toISOString(),
    collectionName:collection,modelName:'Winter',backdropName:'Black',
  }));
  const options={portfolio:[plan],fetcher,pause:async()=>{},beforeWrite:async()=>{state.guards++;},
    variantReader:async()=>({ok:true,complete:true,day:{count:state.weak?0:2,q1:50},
      week:{count:9,q1:50},historyDays:30,valueSales:sales}),
    marketReader:async()=>({ok:true,collection,model:'Winter',backdrop:'Black',
      rows:['tg','mrkt','onchain','portals'].map(market=>({market,floor:50,distinctNearFloor:2}))})};
  return {state,plan,target,writes,desired,liveSlot,
    run:(extra=both)=>applyPortfolioSlot(2,'test',{...options,...extra}),
    daily:()=>applyPortfolio('test',options)};
}

test('legacy Tonnel echo cannot retrigger a bid or hide an extra live venue',async()=>{
 const f=fixture();
 f.state.beforeVerification=()=>{f.target.autobuyTonnel=true;};
 const result=await f.run();
 assert.equal(result.changed,true);
 assert.equal(f.writes[0].autobuyTonnel,false);
 f.plan.partialPrice=result.price;
 assert.equal((await f.daily()).changed,0);
 assert.equal(f.writes.length,1);
 for(const field of ['autobuyMrkt','autobuyOther']){
  const g=fixture();
  g.state.beforeVerification=()=>Object.assign(g.target,{autobuyTonnel:true,[field]:true});
  await assert.rejects(g.run(),/PORTFOLIO_WRITE_NOT_VERIFIED/);
  assert.equal(g.writes.length,1);
 }
});

test('approved supplemental orders use the same pricing on activation and daily review, never the default 2/8 screen',async()=>{
 const f=fixture();
 Object.assign(f.plan,{limitMode:true,minDay:0,minWeek:3,ceiling:45.13});
 const variantReader=async()=>({ok:true,complete:true,day:{count:0},week:{count:3,q1:50},historyDays:30,
   valueSales:[30,50,120].map((h,i)=>({number:i+1,soldAt:new Date(Date.now()-h*3600000).toISOString(),market:'portals',normalizedPrice:50}))});
 const marketReader=async()=>({ok:true,model:'Winter',backdrop:'Black',rows:['tg','mrkt','portals','onchain'].map(market=>market==='portals'?
   {market,floor:50,listings:[{number:8,price:50},{number:9,price:50}]}:{market,floor:null,listings:[]})});
 const readers={marketReader,variantReader};
 const result=await f.run({...both,...readers});
 assert.equal(result.price,45.13);
 assert.equal(f.writes.length,1);
 assert.equal(f.state.reads,3);
 assert.equal(f.state.guards,1);
 f.plan.partialPrice=result.price;
 assert.equal((await f.run(readers)).changed,false);
 assert.equal(f.writes.length,1);
 const g=fixture();
 Object.assign(g.plan,{limitMode:true,minDay:0,minWeek:3,ceiling:45.13});
 g.state.beforeSecond=()=>{g.state.balance=45.2;};
 assert.equal((await g.run({...both,...readers})).reason,'BALANCE_INSUFFICIENT_FOR_SINGLE_PURCHASE');
 assert.equal(g.writes.length,0);
});

test('partial activation changes only the identified inactive slot after two inventory reads',async()=>{
  const f=fixture();
  f.state.beforeSecond=()=>f.state.slots.reverse();
  assert.equal((await f.run()).price,44);
  assert.equal(f.writes.length,1);
  assert.equal(f.state.reads,3);
  assert.equal(f.state.guards,1);
  for(const [k,v] of Object.entries(venueFlags('portals')))assert.equal(f.target[k],v);
  assert.equal(f.target.portalsAutobuyQuantity,1);
  assert.deepEqual(f.target.backdropNames,['Black']);
});

test('partial activation requires both approval options and cannot rewrite a preserved or skipped slot',async()=>{
  for(const extra of [{},{allowManualActivation:true},{allowApprovedReplacement:true}]){
    const f=fixture();
    Object.assign(f.target,f.desired);
    assert.equal((await f.run(extra)).changed,false);
    assert.equal(f.writes.length,0);
  }
  const live=fixture({live:true});
  assert.equal((await live.run()).reason,'PRESERVED_EXISTING');
  assert.equal(live.writes.length,0);
  const skipped=fixture();
  skipped.plan.partialSkipped=true;
  assert.equal((await skipped.run()).reason,'PARTIAL_SKIPPED');
  assert.equal((await skipped.daily()).changed,0);
  assert.equal(skipped.state.reads,0);
});

test('slot drift, active overlaps and a fourth Chill Flame are checked before pricing and again before PUT',async()=>{
  const actions=[
    f=>Object.assign(f.target,f.liveSlot),
    f=>{f.target.portalsAutobuyMaxPrice=2;},
    f=>{f.target.autobuyTg=true;},
    f=>{f.target.numberPattern='3';},
    f=>{f.target.symbolNames=['Clover'];},
    f=>{f.state.slots.push({_id:id(3),...f.liveSlot});},
    f=>{f.state.slots.push({_id:id(3),...f.liveSlot,modelNames:[]});},
    f=>{for(let k=3;k<=5;k++)f.state.slots.push({_id:id(k),...f.liveSlot,modelNames:['Different '+k]});},
  ];
  for(const action of actions)for(const late of [false,true]){
    const f=fixture({collection:'Chill Flame'});
    if(late)f.state.beforeSecond=()=>action(f);else action(f);
    await assert.rejects(f.run(),late?/SLOT_CHANGED_DURING_ANALYSIS/:/^Error: SLOT_CHANGED$/);
    assert.equal(f.state.guards,0);
    assert.equal(f.writes.length,0);
  }
});

test('even a matching partial proposal respects the final balance, pause and provider readback',async()=>{
  const funds=fixture();
  funds.state.beforeSecond=()=>{funds.state.balance=44;};
  assert.equal((await funds.run()).reason,'BALANCE_INSUFFICIENT_FOR_SINGLE_PURCHASE');
  assert.equal(funds.writes.length,0);
  const paused=fixture();
  await assert.rejects(paused.run({...both,beforeWrite:async()=>{throw Error('AUTOMATION_PAUSED');}}),/AUTOMATION_PAUSED/);
  assert.equal(paused.writes.length,0);
  const wrong=fixture();
  wrong.state.beforeVerification=()=>{wrong.target.autobuyTg=true;};
  await assert.rejects(wrong.run(),/PORTFOLIO_WRITE_NOT_VERIFIED/);
  assert.equal(wrong.writes.length,1);
});

test('daily partial checks skip disabled, edited or drifted subscriptions even if the market weakens',async()=>{
  for(const edit of [{portalsAutobuy:false},{autobuyTg:true},{portalsAutobuyQuantity:2},
    {portalsAutobuyMaxPrice:39.99},{symbolNames:['King']},{numberPattern:'123'},
    {modelNames:['Summer']},{backdropNames:['Onyx Black']}])
  for(const late of [false,true])for(const weak of [false,true]){
    const f=fixture({live:true});
    f.state.weak=weak;
    if(late)f.state.beforeSecond=()=>Object.assign(f.target,edit);else Object.assign(f.target,edit);
    const report=await f.daily();
    assert.equal(report.skipped,1);
    assert.equal(report.lastPrice,undefined);
    assert.equal(f.state.guards,0);
    assert.equal(f.writes.length,0);
  }
});

test('daily partial checks keep approved venue flags and return only verified prices or disablement',async()=>{
  for(const legacy of [false,true]){
    const f=fixture({live:true,legacy});
    const report=await f.daily();
    assert.equal(report.lastPrice,44);
    assert.equal(f.target.subscriptionName,'Manual');
    assert.equal(f.writes.length,1);
    for(const [k,v] of Object.entries(f.plan.partialFlags))assert.equal(f.target[k],v);
    f.plan.partialPrice=report.lastPrice;
    f.state.weak=true;
    const weak=await f.daily();
    assert.equal(weak.disabled,true);
    assert.equal(weak.lastPrice,undefined);
    assert.equal(f.target.portalsAutobuy,false);
    f.state.weak=false;
    assert.equal((await f.daily()).changed,0);
    assert.equal(f.writes.length,2);
  }
});
