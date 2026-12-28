import test from 'node:test';
import assert from 'node:assert/strict';
import {checkDailySlots} from './daily-slots.js';
import {applyPortfolio,applyPortfolioSlot} from './portfolio.js';
import {venueFlags} from './value-policy.js';

const noop=async()=>{};
const HOUR=3600000;
const target={collection:'Card',model:'Ace',backdrop:'Black'};
const flags=venueFlags('mrkt');
const id='c'.repeat(24);
const mockHistory=(prices,now)=>({
  ok:true,complete:true,historyDays:30,day:{count:2,q1:50},week:{count:prices.length,q1:50},
  valueSales:prices.map((normalizedPrice,i)=>({...target,market:'mrkt',number:i+1,normalizedPrice,
    soldAt:new Date(now-[1,4,26,34,55,64,76,80,113][i]*HOUR).toISOString()})),
});

async function review({current=40,prices=Array(9).fill(50),extra=0,edit,change,broken,configure,marketBased=false,allMarkets=false}={}){
  const live={_id:id,collectionName:'Card',modelNames:['Ace'],backdropNames:['Black'],portalsAutobuy:true,
    portalsAutobuyQuantity:1,portalsAutobuyMaxPrice:current,...flags};
  const others=Array.from({length:extra},(_,index)=>({...live,_id:String(index+1).repeat(24),modelNames:['Other'+index]}));
  const row={...target,slot:1,subscriptionId:id,partial:true,pricing:'value',allowWatch:true,venue:'mrkt',
    limitMode:true,minDay:0,minWeek:3,partialPrice:current,ceiling:50,partialFlags:{...flags}};
  configure?.(row,live);
  edit?.(live);
  let plan={id:'legacy',status:'completed',partial:true,rows:[row]},state,checks=0;
  const jobs=[],writes=[];
  const store={marketBased,allMarkets,isPaused:async()=>false,isAutopilotEnabled:async()=>true,
    acquireBidLease:async()=>1,releaseBidLease:noop,claimDay:async()=>1,releaseDay:noop,
    finishDay:noop,getDayReport:noop,saveDayReport:noop,saveReport:noop,
    getActiveResearchPlan:async()=>structuredClone(plan),saveActiveResearchPlan:async p=>{plan=structuredClone(p);},
    getDailySlots:async()=>structuredClone(state),saveDailySlots:async(_,s)=>{state=structuredClone(s);}};
  const fetcher=async(url,o)=>{
    const data=x=>({ok:true,status:200,json:async()=>structuredClone(x)});
    if(o.method==='PUT'){
      assert.equal(state.pendingWrite,true);
      if(marketBased&&JSON.parse(o.body).portalsAutobuy)
        assert.equal(plan.rows[0].pendingMarketPrice,JSON.parse(o.body).portalsAutobuyMaxPrice);
      assert.ok(url.pathname.endsWith('/'+id));
      if(allMarkets&&JSON.parse(o.body).portalsAutobuy){
        assert.equal(plan.rows[0].pendingVenue,'all4');
        assert.equal(plan.rows[0].venue,'mrkt');
      }
      const body=JSON.parse(o.body);writes.push(body);Object.assign(live,body);
      if(broken==='readback')live.autobuyOnchain=false;
      return data({});
    }
    if(url.pathname.endsWith('/user/me'))return data({isAutobuyEnabled:true,tonBalance:100});
    assert.ok(url.pathname.endsWith('/user/subscriptions'));
    if(++checks===2)change?.(live,others);
    return data([live,...others]);
  };
  const variantReader=async()=>broken==='history'?{ok:true,complete:false}:mockHistory(prices,Date.now());
  const marketReader=async()=>({...target,ok:!broken||broken==='readback',rows:['tg','mrkt','portals','onchain'].map(market=>{
    const listings=market==='mrkt'?[{price:50,number:111},{price:51,number:112}]:[];
    return {market,count:listings.length,floor:listings[0]?.price??null,listings,observedAt:Date.now()};
  })});
  const apply=(key,opts)=>applyPortfolio(key,{...opts,fetcher,marketReader,variantReader,pause:noop});
  const step=message=>checkDailySlots({message,key:'mock',store,apply,now:new Date('2026-12-27T15:15Z'),
    reader:async()=>({ok:true,data:[live,...others]}),
    send:noop,enqueue:async(_,m)=>jobs.push(m)});
  await step();assert.equal(jobs.length,1);
  const first=jobs.shift();
  const report=await step(first);
  assert.equal(report.status,broken==='readback'?'error':'completed');
  if(broken==='readback'){
    const retry=await step(first);
    assert.equal(retry.status,'blocked');
    assert.match(retry.details.at(-1),/Не подтверждены все четыре площадки/);
    assert.equal(jobs.length,0);
    assert.equal(writes.length,1);
  }
  return {live,plan,writes,checks,report};
}

test('all-market review migrates even unchanged prices, guards the previous route, and verifies all switches',async()=>{
  const opts={allMarkets:true,marketBased:true,current:46};
  const f=await review(opts);
  assert.equal(f.writes.length,1);
  assert.equal(f.checks,3);
  assert.equal(f.plan.rows[0].venue,'all4');
  assert.equal(f.plan.rows[0].pendingVenue,undefined);
  assert.deepEqual(f.plan.rows[0].partialFlags,venueFlags('all4'));
  for(const name of ['autobuyTg','autobuyMrkt','autobuyPortals','autobuyOnchain'])assert.equal(f.live[name],true);
  assert.equal(f.live.autobuyTonnel,false);
  assert.equal(f.live.portalsAutobuyQuantity,1);
  assert.equal(f.live.portalsAutobuyMaxPrice,46);
  for(const changed of [{edit:s=>{s.autobuyTg=true;}},{change:s=>{s.autobuyPortals=true;}},
    {edit:s=>{s.portalsAutobuy=false;}},{broken:'history'},{broken:'market'}])
   assert.deepEqual((await review({...opts,...changed})).writes,[]);
  const limited=await review({...opts,current:40,configure:r=>{r.ownerCeiling=41;}});
  assert.equal(limited.live.portalsAutobuyMaxPrice,41);
});
test('a provider ignoring any one of the four switches never promotes the pending venue to verified',async()=>{
  const f=await review({marketBased:true,allMarkets:true,broken:'readback'});
  assert.equal(f.writes.length,1);
  assert.equal(f.plan.rows[0].pendingVenue,'all4');
  assert.equal(f.plan.rows[0].venue,'mrkt');
  assert.equal(f.plan.rows[0].partialPrice,40);
  assert.equal(f.report.changed,0);
});
test('new daily market review ignores stale caps but publishes first and protects changed slots',async()=>{
  const cfg={marketBased:true,configure:r=>{r.ceiling=40;}};
  const f=await review(cfg);
  assert.equal(f.live.portalsAutobuyMaxPrice,46);
  assert.equal(f.plan.rows[0].ceiling,46);
  assert.equal(f.plan.rows[0].expectedExit,49.99);
  assert.equal(f.plan.rows[0].pendingMarketPrice,undefined);
  assert.equal(f.checks,3);
  for(const changed of [{edit:s=>{s.portalsAutobuyMaxPrice=41;}},{broken:'history'},{broken:'market'}])
    assert.deepEqual((await review({...cfg,...changed})).writes,[]);
});
test('pre-policy orders never increase on resale evidence alone, even for an old watch model',async()=>{
  const held=await review();
  assert.deepEqual(held.writes,[]);assert.equal(held.live.portalsAutobuyMaxPrice,40);
  for(const allowWatch of [true,false]){
    const lowered=await review({current:49,configure:r=>{r.allowWatch=allowWatch;}});
    assert.equal(lowered.writes.length,1);assert.equal(lowered.live.portalsAutobuy,true);
    assert.equal(lowered.live.portalsAutobuyMaxPrice,45.62);
    assert.equal(lowered.plan.rows[0].partialPrice,45.62);assert.equal(lowered.checks,3);
    assert.equal(lowered.plan.rows[0].automatic,undefined);
  }
});
test('an entry followed by supported demand may raise an existing weekly price within its own cap',async()=>{
  const f=await review({prices:[50,50,45,50,50,50,50,50,50]});
  assert.equal(f.writes.length,1);assert.equal(f.live.portalsAutobuyMaxPrice,45.62);
  assert.equal(f.live.autobuyMrkt,true);assert.equal(f.live.autobuyPortals,false);
});
test('a broad legacy order is constrained by weekly evidence without enabling a new venue',async()=>{
  const f=await review({current:49,configure:r=>{
    r.pricing='competitive';r.minDay=2;r.minWeek=8;delete r.limitMode;delete r.venue;
  }});
  assert.equal(f.writes.length,1);assert.equal(f.live.portalsAutobuyMaxPrice,46);
  assert.equal(f.live.autobuyMrkt,true);assert.equal(f.live.autobuyTg,false);
});
test('incomplete data, changed slots and filled orders are never overwritten',async()=>{
  for(const options of [{broken:'history'},{broken:'books'},{edit:s=>{s.portalsAutobuy=false;}},
   {edit:s=>{s.portalsAutobuyMaxPrice=34;}},{change:s=>{s.autobuyTg=true;}},
   {change:s=>{s.modelNames=['New'];}},{configure:r=>{delete r.partialFlags;}}]){
    const f=await review({current:49,...options});assert.equal(f.writes.length,0);
  }
});
test('collection trim needs four live rows at both checks and a verified managed slot',async()=>{
  const f=await review({extra:3});
  assert.equal(f.writes.length,1);assert.equal(f.live.portalsAutobuy,false);
  assert.equal(f.plan.rows[0].vacant._id,id);assert.equal(f.checks,3);
  for(const options of [{extra:2},{extra:3,change:(_,others)=>others.pop()},
    {extra:3,edit:s=>{s.autobuyPortals=true;}},{extra:3,change:s=>{s.portalsAutobuyMaxPrice=35;}}]){
    assert.equal((await review(options)).writes.length,0);
  }
});
test('the legacy review marker never authorizes activation of a vacant slot',async()=>{
  const row={slot:1,...target,pricing:'value',venue:'mrkt',partial:true,weekly:true,reviewLegacy:true};
  await assert.rejects(applyPortfolioSlot(1,'mock',{portfolio:[row],allowManualActivation:true,
    allowApprovedReplacement:true,beforeWrite:noop,fetcher:()=>assert.fail()}),/INVALID_VALUE_TARGET/);
});
