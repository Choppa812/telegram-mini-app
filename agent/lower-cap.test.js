import test from 'node:test';
import assert from 'node:assert/strict';
import { lowerCap } from './lower-cap.js';

const woofee={_id:'a'.repeat(24),collectionName:'Snoop Dogg',modelNames:['Woofee'],backdropNames:['Black'],portalsAutobuy:true,portalsAutobuyQuantity:1,portalsAutobuyMaxPrice:31.84,autobuyPortals:true};
function fixture(working=31.84){
  let slot={...woofee,portalsAutobuyMaxPrice:working};
  const other={collection:'Snoop Dogg',model:'Other',backdrop:'Black',ceiling:25};
  let plan={status:'completed',rows:[other,{collection:'Snoop Dogg',model:'Woofee',backdrop:'Black',ceiling:31.84,subscriptionId:slot._id}]};
  const writes=[];
  const store={acquireBidLease:async()=>1,releaseBidLease:async()=>{},acquireCatalogLease:async()=>assert.fail('read-only research must not block a lower cap'),
    isPaused:async()=>false,getActiveResearchPlan:async()=>plan,saveActiveResearchPlan:async value=>{plan=value;}};
  const context={store,key:'test',collection:'Snoop Dogg',model:'Woofee',limit:30.24,
    reader:async()=>({ok:true,data:[slot]}),write:async(id,body)=>{
      assert.equal(plan.rows[1].ceiling,30.24);
      assert.equal(id,slot._id);
      writes.push(body);slot={...slot,...body};
    }};
  return {context,writes,other,get plan(){return plan;}};
}
test('lowers only the requested ceiling and existing working bid',async()=>{
  const f=fixture();
  assert.match(await lowerCap(f.context),/подтверждает ставку 30,24/);
  assert.equal(f.plan.rows[0],f.other);
  assert.equal(f.writes[0].portalsAutobuyQuantity,1);
  assert.equal(f.writes[0].autobuyPortals,true);
  assert.equal(f.writes.length,1);
});
test('a lower bid or a pause never results in a write',async()=>{
  const f=fixture(29);
  assert.match(await lowerCap(f.context),/подтверждает ставку 29,00/);
  assert.equal(f.writes.length,0);
  f.context.store.isPaused=async()=>true;
  assert.match(await lowerCap(f.context),/на паузе/);
  assert.equal(f.writes.length,0);
});
