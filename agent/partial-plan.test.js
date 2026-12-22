import test from 'node:test';
import assert from 'node:assert/strict';
import {isPartialResearch,partialPlan,partialSlotKey,partialSlotSnapshot,samePartialSlot,isPartialFree} from './partial-plan.js';
import {VALUE_VERSION,venueFlags} from './value-policy.js';

const now=Date.now();
const bid=(model,collection='Toy')=>({collection,model,backdrop:'Black',ceiling:40,checkedAt:now-10,
 value:{market:'mrkt',price:40,watch:false,day:2,week:8}});
const empty=id=>({_id:id,portalsAutobuy:false,portalsAutobuyQuantity:0,...venueFlags(null)});
const active=(id,model,collection='Toy')=>({...empty(id),collectionName:collection,
 modelNames:[model],backdropNames:['Black'],portalsAutobuy:true,portalsAutobuyQuantity:1,
 portalsAutobuyMaxPrice:38,...venueFlags('mrkt')});
const rule=(s,slot)=>({slot,subscriptionId:s._id,collection:s.collectionName,model:s.modelNames[0],
 backdrop:'Black',ceiling:45,pricing:'value',venue:'mrkt',allowWatch:false,minWeek:8,minDay:2});
function research(slots,selected){
 return {id:'r',fullCatalog:true,valuationVersion:VALUE_VERSION,scope:'Black',collectionCaps:{'Chill Flame':3},
  status:'insufficient',finishedAt:now,slotTarget:slots.length,slots,selected};
}

test('one already active match is preserved without a new order or a change to legacy venue and ceiling rules',()=>{
 const a={...active('a','Green'),autobuyPortals:true,autobuyTg:true};
 const slots=[a,active('b','Red'),empty('c')];
 const run=research(slots,[bid('Green')]);
 const previous={status:'completed',rows:[{...rule(a,9),pricing:'competitive',venue:undefined,minWeek:9},rule(slots[1],5)]};
 const original=structuredClone({run,previous});
 const p=partialPlan(run,[...slots].reverse(),previous,now);
 assert.deepEqual(p.matched,[1]);
 assert.equal(p.additions.length,0);
 assert.equal(p.free,1);
 assert.deepEqual(p.rows.map(r=>[r.slot,r.subscriptionId,r.pricing,r.ceiling,r.minWeek,r.partialPrice]),[
  [1,'a','competitive',45,9,38],[2,'b','value',45,8,38]]);
 assert.ok(p.rows.every(r=>r.preserveExisting&&r.partial));
 assert.deepEqual(p.rows[0].partialFlags,{autobuyPortals:true,autobuyTg:true,autobuyMrkt:true,autobuyTonnel:false});
 assert.deepEqual({run,previous},original);
});

test('a 32-slot account with nine working orders keeps them and can add one new candidate without rearming the other 22',()=>{
 const slots=Array.from({length:32},(_,i)=>i<9?active('sub-'+i,'Model '+i):empty('sub-'+i));
 const previous={status:'completed',rows:slots.map((s,i)=>rule(active(s._id,'Model '+i),i+1))};
 const run=research(slots,[bid('Model 3'),bid('First new')]);
 const p=partialPlan(run,slots.toReversed(),previous,now);
 assert.deepEqual(p.matched,[4]);
 assert.equal(p.rows.length,10);
 assert.equal(p.retained.length,9);
 assert.equal(p.free,22);
 assert.equal(p.additions.length,1);
 assert.equal(p.additions[0].model,'First new');
 assert.equal(new Set(p.rows.map(r=>r.subscriptionId)).size,10);
 assert.ok(p.retained.every(r=>r.preserveExisting&&r.ceiling===45));
 assert.ok(p.additions.every(r=>r.replaces.portalsAutobuy===false&&r.ceiling===40));
});

test('new rows target only free places, reserve exact matches first and never revive unselected inactive rules',()=>{
 const paused={...active('b','Red'),portalsAutobuy:false};
 const former={...active('z','Green'),portalsAutobuy:false};
 const slots=[active('s','Private'),paused,former,empty('c'),empty('a')];
 const previous={status:'completed',rows:[rule(former,1),rule(paused,2)]};
 const run=research(slots,[bid('Yellow'),bid('Red')]);
 const p=partialPlan(run,slots,previous,now);
 assert.deepEqual(p.unmanaged,[1]);
 assert.equal(p.retained.length,0);
 assert.equal(p.free,2);
 assert.deepEqual(p.rows.map(r=>[r.slot,r.subscriptionId,r.model]),[[2,'b','Red'],[5,'a','Yellow']]);
 assert.deepEqual(p,partialPlan(run,slots.toReversed(),previous,now));
 assert.deepEqual(p.rows,partialPlan(run,structuredClone(slots),previous,now).rows);
 for(const r of p.rows){
  assert.equal(r.partial,true);
  assert.equal(r.manualActivation,true);
  assert.equal(r.preserveExisting,false);
  assert.equal(r.venue,'mrkt');
  assert.equal(r.pricing,'value');
  assert.equal(r.minWeek,8);
  assert.equal(r.minDay,2);
  assert.equal(r.replaces.portalsAutobuy,false);
  assert.equal(samePartialSlot(slots[r.slot-1],r.replaces),true);
 }
});

test('active higher prices, different venues, broad filters, duplicate active orders and custom filters never create overlapping orders',()=>{
 for(const drift of [{portalsAutobuyMaxPrice:45},venueFlags('portals'),{modelNames:[]},
     {modelNames:['A','B']},{backdropNames:[]},{symbolNames:['Heart']},{numberPattern:'123'}]){
  const slots=[{...active('x','A'),...drift},empty('y')];
  const p=partialPlan(research(slots,[bid('A')]),slots,null,now);
  assert.equal(p.rows.length,0);
  assert.equal(p.skipped[0].reason,'ACTIVE_CONFLICT');
 }
 const slots=[active('x','A'),active('y','A'),empty('z')];
 assert.equal(partialPlan(research(slots,[bid('A')])).skipped[0].reason,'ACTIVE_CONFLICT');
});

test('unverified or manually altered former partial orders are outside automatic management',()=>{
 const a=active('a','Green');
 const slots=[a,empty('b'),empty('c')];
 const run=research(slots,[bid('New')]);
 const old={...rule(a,1),partial:true,partialPrice:38,partialFlags:venueFlags('mrkt')};
 for(const drift of [{partialSkipped:true},{partialPrice:37},{partialPrice:undefined},{partialFlags:undefined},
  {partialFlags:venueFlags('portals')},{partialFlags:{autobuyMrkt:true}}]){
  const p=partialPlan(run,slots,{status:'completed',rows:[{...old,...drift}]},now);
  assert.deepEqual(p.unmanaged,[1]);
  assert.equal(p.rows.length,1);
  assert.equal(p.rows[0].model,'New');
 }
 assert.equal(partialPlan(run,slots,{status:'completed',rows:[old]},now).retained.length,1);
});

test('the three Chill Flame limit counts every active position, including unmanaged positions',()=>{
 const chill='Chill Flame';
 const slots=[active('a','X',chill),active('b','Y',chill),empty('c'),empty('d'),empty('e')];
 const run=research(slots,[bid('X',chill),bid('Z',chill),bid('W',chill),bid('Gift')]);
 const p=partialPlan(run,slots,null,now);
 assert.deepEqual(p.matched,[1]);
 assert.deepEqual(p.additions.map(r=>r.model),['Z','Gift']);
 assert.equal(p.skipped[0].reason,'COLLECTION_LIMIT');
 assert.equal(p.free,1);
 slots.splice(2,2,active('c','Z',chill),active('d','W',chill));
 assert.throws(()=>partialPlan(run,slots,null,now),/COLLECTION_LIMIT/);
});

test('protected disabled slots are not free and the remaining slot follows candidate priority',()=>{
 const slots=[{...empty('a'),symbolNames:['One']},{...empty('b'),numberPattern:'123'},
  {...empty('d'),portalsAutobuyQuantity:2},empty('c')];
 assert.deepEqual(slots.map(isPartialFree),[false,false,false,true]);
 const p=partialPlan(research(slots,[bid('First'),bid('Next')]),slots,null,now);
 assert.equal(p.additions[0].model,'First');
 assert.equal(p.additions[0].subscriptionId,'c');
 assert.equal(p.skipped[0].reason,'NO_FREE_SLOT');
 assert.equal(p.free,0);
});

test('snapshot comparison ignores API order and metadata but detects every trading-field change and ID mismatch',()=>{
 const slots=[active('a','A'),empty('b')],run=research(slots,[bid('New')]);
 const snapshot=partialSlotSnapshot(slots[0]);
 assert.equal(partialSlotKey(slots),partialSlotKey(slots.toReversed().map(s=>({...s,updatedAt:123}))));
 for(const [key,value] of Object.entries({_id:'z',collectionName:'Gift',modelNames:['Other'],backdropNames:['Blue'],
  portalsAutobuy:false,portalsAutobuyQuantity:0,portalsAutobuyMaxPrice:38.01,symbolNames:['Heart'],numberPattern:'1234',
  autobuyTg:true,autobuyMrkt:false,autobuyTonnel:true,autobuyPortals:true})){
  const changed=[{...slots[0],[key]:value},slots[1]];
  assert.notEqual(partialSlotKey(slots),partialSlotKey(changed));
  assert.equal(samePartialSlot(changed[0],snapshot),false);
  assert.throws(()=>partialPlan(run,changed,null,now),/PARTIAL_SLOTS_CHANGED/);
 }
 assert.throws(()=>partialPlan(run,[...slots,empty('x')],null,now),/PARTIAL_SLOTS_CHANGED/);
 assert.throws(()=>partialPlan(run,[slots[0],slots[0]],null,now),/PARTIAL_INVALID_SLOTS/);
 assert.throws(()=>partialPlan(run,[slots[0],{_id:'b'}],null,now),/PARTIAL_INVALID_SLOTS/);
});

test('only fresh completed real selections for the exact Black combination can generate a partial order',()=>{
 const slots=[empty('a'),empty('b'),empty('c')];
 const run=research(slots,[bid('A')]);
 assert.equal(isPartialResearch(run),true);
 for(const patch of [{scope:'All'},{fullCatalog:false},{selected:[]},{status:'running'},
  {valuationVersion:0},{selected:[bid('A'),bid('B'),bid('C')]}]){
  assert.equal(isPartialResearch({...run,...patch}),false);
  assert.throws(()=>partialPlan({...run,...patch},slots,null,now),/PARTIAL_RESEARCH_REQUIRED/);
 }
 const r=run.selected[0];
 for(const [patch,re] of [[{checkedAt:now-86400001},/EXPIRED/],[{checkedAt:now+1},/EXPIRED/],
  [{paperOnly:true},/PAPER_ONLY/],[{backdrop:'Onyx Black'},/BLACK_ONLY/],
  [{ceiling:41},/INVALID_VALUE_TARGET/],[{value:{...r.value,paperOnly:true}},/PAPER_ONLY/]]){
  assert.throws(()=>partialPlan(research(slots,[{...r,...patch}]),slots,null,now),re);
 }
 for(const invalid of [{day:1},{week:7},{day:9},{day:undefined},{week:undefined},{week:8.1},{market:'onchain'},{price:NaN}]){
  const value={...r.value,...invalid};
  assert.throws(()=>partialPlan(research(slots,[{...r,value}]),slots,null,now),/INVALID_VALUE_TARGET/);
 }
 assert.throws(()=>partialPlan(run,slots,null,now+86400001),/EXPIRED/);
 assert.throws(()=>partialPlan(research(slots,[r,r]),slots,null,now),/PARTIAL_DUPLICATE/);
 assert.throws(()=>partialPlan(run,slots,{status:'applying',rows:[]},now),/PARTIAL_PREVIOUS_PLAN/);
});
