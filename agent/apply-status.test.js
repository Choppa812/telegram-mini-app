import test from 'node:test';
import assert from 'node:assert/strict';
import {applyStatus} from './apply-status.js';
import {planView} from './bot-views.js';
import {menuCommand,menuKeyboard} from './bot-menu.js';
test('slot reconciliation is available with or without a proposal and only requests status',()=>{
 for(const token of [undefined,'a'.repeat(16)]){
  const button=menuKeyboard(token).keyboard.flat().find(b=>b.text==='Сверить слоты');
  assert.equal(menuCommand(button.text),'/applystatus');
 }
});

test('a blocked plan shows actual bids, excess prices and new slots without offering confirmation again',async()=>{
 const row={subscriptionId:'a',slot:1,collection:'Gift',model:'One',backdrop:'Black',ceiling:15,history:{day:{count:2},week:{count:9}}};
 const plan={id:'blocked',status:'blocked',failedSlot:1,index:0,rows:[row,{...row,slot:2,subscriptionId:'b'}]};
 const run={id:plan.id,scope:'Black',status:'completed',index:1,slotTarget:1,candidates:[row],selected:[row],finishedAt:Date.now()};
 const store={getActiveResearchPlan:async()=>plan,getResearchRun:async()=>run};
 const actual={_id:'a',collectionName:'Gift',modelNames:['One'],backdropNames:['Black'],portalsAutobuy:true,portalsAutobuyQuantity:1,portalsAutobuyMaxPrice:16};
 const text=await applyStatus({store,reader:async()=>({ok:true,data:[actual,{...actual,_id:'b',modelNames:['Other']},{_id:'new',portalsAutobuy:false}]})});
 assert.match(text,/Всего включено по API 2\/3/);
 assert.match(text,/в пределах потолков активных 0\/2/);
 assert.match(text,/выше потолка 15 TON/);
 assert.match(text,/Включены с другими настройками — №1, 2/);
 assert.doesNotMatch(text,/Other .+выше потолка/);
 assert.match(text,/Other \/ Black/);
 assert.match(text,/причина не была сохранена/);
 const view=await planView({store});
 assert.match(view.text,/Запустить анализ/);
 assert.doesNotMatch(view.text,/confirmplan/);
 assert.deepEqual(view.options,{});
});
test('status uses current provider state rather than treating all processed orders as active',async()=>{
 const rows=[{slot:1,subscriptionId:'a',collection:'Chill Flame',model:'Oracle',backdrop:'Black'},{slot:2,subscriptionId:'b',collection:'Gift',model:'Model',backdrop:'Black'}];
 const plan={status:'completed',index:2,rows,results:[{slot:1,changed:true},{slot:2,reason:'INSUFFICIENT_EXACT_SALES'}]},before=JSON.stringify(plan);
 const text=await applyStatus({store:{getActiveResearchPlan:async()=>plan},key:'test',reader:async path=>{
  assert.equal(path,'/user/subscriptions');
  return {ok:true,data:[{_id:'a',collectionName:'Chill Flame',modelNames:['Oracle'],backdropNames:['Black'],portalsAutobuy:true,portalsAutobuyQuantity:1,portalsAutobuyMaxPrice:23.44},{_id:'b',collectionName:'Other',portalsAutobuy:false}]};
 }});
 assert.match(text,/активных 1\/2, Chill Flame 1/);assert.match(text,/недостаточно продаж/);
 assert.equal(JSON.stringify(plan),before);
});
test('status does not fabricate a successful provider check on failure',async()=>{
 await assert.rejects(applyStatus({store:{getActiveResearchPlan:async()=>({rows:[]})},key:'test',reader:async()=>({ok:false})}),/ACCOUNT_READ_FAILED/);
});
test('during a live application a failed read reports progress without asserting active slots',async()=>{
 const store={getActiveResearchPlan:async()=>({status:'applying',index:2,partial:true,additions:['a','b','c']})};
 for(const reader of [async()=>({ok:false}),async()=>{throw Error('TIMED_OUT');}]){
  const text=await applyStatus({store,reader});
  assert.match(text,/обработано 2 из 3/);
  assert.match(text,/не подтверждено/);
  assert.doesNotMatch(text,/включено по API/);
 }
});
