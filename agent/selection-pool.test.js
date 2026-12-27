import test from 'node:test';
import assert from 'node:assert/strict';
import {selectWithReserves} from './research-selection.js';
import {partialPlan,bidTerms} from './partial-plan.js';
import {VALUE_VERSION,venueFlags,giftKey} from './value-policy.js';
import {mayConfirm} from './research-confirmation.js';

const now=Date.now();
const slot=(i,collectionName)=>({_id:String(i),collectionName,modelNames:collectionName?['Existing'+i]:[],
 backdropNames:collectionName?['Black']:[],portalsAutobuy:!!collectionName,portalsAutobuyQuantity:collectionName?1:0,
 portalsAutobuyMaxPrice:collectionName?45:null,...venueFlags(collectionName?'mrkt':null)});
function candidate(i,collection='Collection '+Math.floor(i/3)){
 return {collection,model:'Gift'+i,backdrop:'Black',ceiling:45,checkedAt:now-50,pricing:'value',
  market:{ok:true},history:{ok:true,complete:true,historyDays:7},
  weekly:{confirmed:true,reason:'confirmed',cap:46,floor:50,median:50,discount:.08},
  value:{market:'mrkt',day:2,week:8,routeWeek:8,price:45,exit:50,net:2.65,historyDays:7,
   score:1000-i,watch:false,buyFee:.03,sellFee:.02,transfer:0,delayHours:0,entries:2,hits24:1,hits72:2,
   fair:50,median7:50,secondLowest:45}};
}
function fixture(n,rows,changes={}){
 const slots=Array.from({length:n},(_,i)=>slot(i));
 const run={id:'pool',status:'insufficient',startedAt:now-5000,finishedAt:now,
  automatic:true,weekly:true,poolVersion:1,scope:'Black',fullCatalog:true,valuationVersion:VALUE_VERSION,
  limitSearch:true,collectionCaps:{'Chill Flame':3},maxPerCollection:3,reserveTarget:10,
  balance:100,reviewBalance:100,slots,autoFree:slots.map(s=>s._id),slotTarget:n,qualified:rows,...changes};
 Object.assign(run,selectWithReserves(run,now));
 run.status=run.selected.length===n?'completed':'insufficient';
 return run;
}
const make=n=>Array.from({length:n},(_,i)=>candidate(i));
const all=r=>[...r.selected,...r.reserves,...r.alternates];
const map=r=>partialPlan(r,r.slots,null,now);

test('all authorized vacancies first, ten visible backups, then every remaining verified alternative',()=>{
 for(const count of [1,32,41]){
  const run=fixture(count,make(65));
  assert.equal(run.selected.length,count);
  assert.equal(run.reserves.length,10);
  assert.equal(run.alternates.length,65-count-10);
  assert.equal(new Set(all(run).map(giftKey)).size,65);
  assert.equal(mayConfirm(run,now),false);
  const result=map(run);
  assert.equal(result.additions.length,count);
  assert.equal(result.free,0);
  assert.equal(result.rows.length,count);
  assert.equal(result.alternates.length,run.alternates.length);
  for(const [i,r] of result.alternates.entries()){
   assert.deepEqual(r,{...bidTerms(run.alternates[i]),automatic:true});
   assert.equal(r.subscriptionId,undefined);assert.equal(r.slot,undefined);
  }
 }
});

test('fill 7 available slots in a 32-slot account and keep blocked collection candidates for later vacancies',()=>{
 const slots=Array.from({length:32},(_,i)=>slot(i,i<25?'Active '+Math.floor(i/3):undefined));
 const candidates=[candidate(-3,'Active 0'),candidate(-2,'Active 8'),candidate(-1,'Active 8'),
  candidate(0,'Active 8'),...make(18)];
 const run=fixture(32,candidates,{slots});
 const result=map(run);
 assert.equal(result.unmanaged.length,25);
 assert.equal(result.additions.length,7);
 assert.equal(result.additions.filter(r=>r.collection==='Active 8').length,2);
 assert.ok(!result.additions.some(r=>r.collection==='Active 0'));
 assert.deepEqual(new Set(result.additions.map(r=>r.slot)),new Set([26,27,28,29,30,31,32]));
 assert.equal(all(run).length,candidates.length);
 const spare=[...result.reserves,...result.alternates];
 assert.ok(spare.some(r=>r.collection==='Active 0'));
 assert.ok(spare.some(r=>r.collection==='Active 8'));
 assert.equal(result.alternates[0].model,'Gift-3');
 assert.equal(spare.length,candidates.length-7);
});

test('saturated collections do not block later primary candidates or create active overlapping bids',()=>{
 const slots=[slot(0,'Full'),slot(1,'Full'),slot(2,'Full'),slot(3),slot(4)];
 const occupied={...candidate(-1,'Full'),model:'Existing0'};
 const rows=[occupied,...make(18).map(r=>({...r,collection:'Full'})),candidate(25,'Other')];
 const run=fixture(5,rows,{slots,autoFree:['3']});
 const result=map(run);
 assert.deepEqual(result.additions.map(r=>r.slot),[4]);
 assert.equal(result.additions[0].model,'Gift25');
 assert.equal(result.reserves.length+result.alternates.length,18);
 assert.equal(result.reserves.some(r=>r.model==='Existing0'),false);
 assert.equal(result.alternates.some(r=>r.model==='Existing0'),false);
 assert.throws(()=>map({...run,alternates:[...run.alternates,occupied]}),/PARTIAL_DUPLICATE/);
});

test('expired, weak, duplicate, unaffordable or simulated proposals cannot consume a rank or the overflow pool',()=>{
 const bad=[
  {paperOnly:true},{backdrop:'Onyx Black'},{checkedAt:now+1},{checkedAt:now-86400001},
  {history:{complete:false}},{market:{ok:false}},{value:{...candidate(1).value,paperOnly:true}},
  {weekly:{...candidate(1).weekly,confirmed:false}},{weekly:{...candidate(1).weekly,cap:44}},
  {value:{...candidate(1).value,hits72:0}},{value:{...candidate(1).value,entries:0}},
  {value:{...candidate(1).value,buyFee:.18}},{value:{...candidate(1).value,transfer:2}},
  {value:{...candidate(1).value,week:7}},{value:{...candidate(1).value,net:1}},
 ].map((v,i)=>({...candidate(-1-i),...v}));
 const valid=make(17);
 const run=fixture(2,[...bad,...valid,...valid],{approvedCaps:{[giftKey(valid[0])]:44}});
 assert.equal(all(run).length,16);
 assert.ok(all(run).every(row=>valid.slice(1).includes(row)));
 assert.equal(map(run).alternates.length,4);
 for(const row of bad)assert.throws(()=>map({...run,alternates:[...run.alternates,row]}));
 assert.throws(()=>map({...run,alternates:[...run.alternates,run.selected[0]]}),/PARTIAL_DUPLICATE/);
 assert.equal(all(fixture(1,valid,{reviewBalance:46.34})).length,0);
 assert.equal(all(fixture(1,valid,{reviewBalance:46.35})).length,17);
});

test('legacy automatic and manual proposals never gain an undisclosed overflow pool',()=>{
 const run=fixture(3,make(30));
 for(const flags of [{poolVersion:undefined},{automatic:false}]){
  const old=fixture(3,make(30),flags);
  assert.equal(old.alternates,undefined);
  assert.equal(map(old).alternates,undefined);
  assert.equal(old.reserves.length,10);
  assert.throws(()=>map({...old,alternates:run.alternates}),/INVALID_VALUE_TARGET/);
 }
});

function liquid(i,changes={},proof={}){
 const row=candidate(i);
 Object.assign(row.value,{mode:'limit',minMargin:1.5,routeWeek:6,demand:4,
  spread:.05,competition:3,watch:true,entries:0,hits24:0,hits72:0,...changes});
 const v=row.value;
 row.ceiling=v.price;
 v.net=v.exit*(1-v.sellFee)-v.transfer-row.ceiling*(1+v.buyFee);
 row.weekly.proof={kind:'liquid',confirmed:true,market:v.market,price:v.price,exit:v.exit,median:v.median7,
  weekExits:v.demand,recentExits:2,volume:v.week,days:3,requiredReturn:.03,...proof};
 return row;
}

test('market prices may exceed a historical cap, without an extra percentage on the resale price',()=>{
 const good=liquid(0,{price:46}); // 47.38 cost, 49 net proceeds; surplus 1.62, less than 4% of 50
 const inadequate=liquid(1,{price:46},{requiredReturn:.05});
 const adequate=liquid(2,{price:44},{requiredReturn:.07});
 const forged=liquid(3,{price:46},{requiredReturn:.07});
 forged.value.net=8;
 const settings={marketBased:true,approvedCaps:{[giftKey(good)]:12}};
 const run=fixture(2,[good,inadequate,adequate,forged],settings);
 assert.deepEqual(run.selected.map(r=>r.model),['Gift0','Gift2']);
 assert.equal(run.reserves.length,0);
 const authorized=map(run).additions;
 assert.equal(authorized[0].ceiling,46);
 assert.ok(authorized.every(r=>r.proofKind==='liquid'&&r.limitMode&&r.weekly&&r.automatic));
 assert.equal(fixture(1,[good],{...settings,marketBased:false}).selected.length,0);
});

test('market ranking ignores counts at old bids and prioritizes actual volume, sales over time and stability',()=>{
 const old=liquid(0,{score:9000,entries:9,hits24:8,hits72:8,repeated30:true,secondLowest:45});
 const choose=b=>fixture(1,[old,b],{marketBased:true}).selected[0];
 assert.equal(choose(liquid(1,{routeWeek:8,demand:6})).model,'Gift1');
 assert.equal(choose(liquid(1,{}, {recentExits:4})).model,'Gift1');
 assert.equal(choose(liquid(1,{spread:.01})).model,'Gift1');
 assert.equal(choose(liquid(1,{depthScore:.65})).model,'Gift1');
 assert.equal(choose(liquid(1,{competition:2})).model,'Gift1');
 assert.equal(choose(liquid(1,{}, {days:5})).model,'Gift1');
 assert.equal(choose({...liquid(1),feedback:{score:1,n:20}}).model,'Gift1');
 const peer=liquid(1,{entries:20,hits72:17,watch:false,score:1e10,repeated30:true});
 const competing=fixture(1,[peer,liquid(0)],{marketBased:true});
 assert.equal(competing.selected[0].model,'Gift0');
});

test('invalid liquidity or stale proof is screened before ranking and rechecked for overflow rows at publication',()=>{
 const bad=[candidate(-1),liquid(-3,{}, {days:1}),liquid(-2,{}, {confirmed:false}),
  liquid(-4,{}, {weekExits:1}),liquid(-5,{}, {market:'portals'}),liquid(-6,{}, {requiredReturn:.01})];
 const run=fixture(1,[...bad,...Array.from({length:16},(_,i)=>liquid(i))],{marketBased:true});
 assert.equal(run.alternates.length,5);
 assert.ok(all(run).every(r=>!bad.includes(r)));
 assert.ok(map(run).alternates.every(r=>r.proofKind==='liquid'));
 for(const r of bad) assert.throws(()=>map({...run,alternates:[...run.alternates,r]}),/INVALID_VALUE_TARGET/);
});
