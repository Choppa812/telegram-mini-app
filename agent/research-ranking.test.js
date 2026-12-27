import test from 'node:test';
import assert from 'node:assert/strict';
import {selectWithReserves} from './research-selection.js';
import {attachPartialPreview,confirmationText,previousKey,researchToken,confirmationKeyboard,mayConfirm} from './research-confirmation.js';
import {VALUE_VERSION,venueFlags} from './value-policy.js';
import {dashboard,planView} from './bot-views.js';

const now=Date.now();
const slot=(i,collectionName)=>({_id:String(i),collectionName,modelNames:['Existing'+i],
 backdropNames:['Black'],portalsAutobuy:!!collectionName,portalsAutobuyQuantity:collectionName?1:0,
 portalsAutobuyMaxPrice:40,...venueFlags(collectionName?'mrkt':null)});
const candidate=(model,changes={},collection='Gift')=>{
 const value={market:'mrkt',watch:false,price:45,exit:50,fair:50,median7:50,secondLowest:45,
  buyFee:.03,sellFee:.02,transfer:0,day:2,week:8,routeWeek:8,score:10,
  entries:2,hits24:1,hits72:2,...changes};
 value.net=value.exit*(1-value.sellFee)-value.transfer-value.price*(1+value.buyFee);
 return {collection,model,backdrop:'Black',ceiling:value.price,checkedAt:now,pricing:'value',
  market:{ok:true},history:{complete:true},value};
};
const choose=(rows,slots=[slot(1)])=>selectWithReserves({maxPerCollection:3,slots,qualified:rows,balance:150});

test('realistic repeat demand outranks a single cheap print, low ceilings and simulated ideas',()=>{
 const weak={watch:true,hits72:0,hits24:0,entries:0};
 const options=[
  candidate('Outlier',{...weak,price:33,entries:1}),
  candidate('No entry',{...weak,score:1e6}),
  candidate('Single entry',{...weak,entries:1}),
  candidate('High expenses',{transfer:2}),
  candidate('Above trades',{exit:57}),
  candidate('No estimate',{exit:undefined}),
  {...candidate('Simulated'),paperOnly:true},
  candidate('Repeat',{score:0}),
 ];
 const copy=structuredClone(options),{selected,reserves}=choose(options);
 assert.deepEqual(selected.map(r=>r.model),['Repeat']);
 assert.deepEqual(reserves.map(r=>r.model),['Single entry','No entry']);
 assert.deepEqual(options,copy);
});

test('feedback is damped, bounded and cannot widen the authorized offer or bypass stronger evidence',()=>{
 const row=candidate('A',{score:20}),peer=candidate('B',{score:10});
 const leader=feedback=>choose([row,{...peer,feedback}]).selected[0];
 assert.equal(leader({score:1,n:1}).model,'A');
 assert.equal(leader({score:42,n:500}).model,'A');
 assert.equal(leader({score:1,n:8}).model,'B');
 assert.equal(leader({score:1,n:8}).ceiling,45);
 const fast=candidate('Quick',{hits24:2});
 const uncertain=candidate('Watch',{watch:true,entries:1,hits72:1});
 uncertain.feedback={score:1,n:500};
 assert.equal(choose([uncertain,row]).selected[0].model,'A');
 assert.equal(choose([row,{...fast,feedback:{score:-1,n:500}}]).selected[0].model,'Quick');
});

test('all collection caps count existing orders first, backups never occupy the remaining place',()=>{
 const slots=[slot(1,'Gift'),slot(2,'Gift'),slot(3,'Hat'),slot(4,'Hat'),slot(5,'Hat'),slot(6)];
 const rows=[candidate('Full',{score:40},'Hat'),candidate('Third',{score:30}),candidate('Fourth',{score:20}),
  ...Array.from({length:11},(_,i)=>candidate('Other'+i,{},'Chill Flame'))];
 const {selected,reserves}=choose(rows,slots);
 assert.deepEqual(selected.map(r=>r.model),['Third']);
 assert.equal(reserves.length,10);
 assert.ok(reserves.every(r=>r.collection==='Chill Flame'));
 assert.equal(choose([candidate('Spare',{},'Hat')],[...slots,slot(7,'Hat')]).selected.length,0);
});

function review(){
 const slots=[slot(1,'Earlier'),slot(2)];
 const run={id:'review',status:'insufficient',scope:'Black',limitSearch:true,fullCatalog:true,
  reserveTarget:10,valuationVersion:VALUE_VERSION,maxPerCollection:3,collectionCaps:{'Chill Flame':3},coverage:[],
  slotTarget:2,slots,balance:130,finishedAt:now,previousKey:previousKey(null),
  selected:[candidate('Main',{transfer:.5})],
  reserves:[candidate('Reserve',{market:'portals',entries:0,hits24:0,hits72:0,watch:true})]};
 attachPartialPreview(run,null);
 return run;
}

test('compact approvals bind the cap and display venue-specific estimates after costs without repeating held orders',()=>{
 const run=review();
 const original=researchToken(run),text=confirmationText(run,now);
 assert.match(text,/№2 · Gift \/ Main · MRKT · 45,00 → 50,00 \(\+2,15\) · спрос 2×/);
 assert.match(text,/З1 · Gift \/ Reserve · Portals · 45,00 → 50,00 \(\+2,65\) · нет сделок в лимите/);
 assert.match(text,/реальные покупки по 1 шт/);
 assert.match(text,/\/applystatus/);
 assert.match(text,/У каждой модели свой лимит/);
 assert.doesNotMatch(text,/Existing1/);
 assert.ok(text.includes(original));
 delete run.maxPerCollection;
 assert.notEqual(researchToken(run),original);
 assert.match(confirmationText(run,now),/меньший из двух/);
});

test('a saved automatic proposal is informational even when it could otherwise be approved manually',async()=>{
 const run=review(),manualToken=researchToken(run);
 run.automatic=true;
 run.autoFree=['2'];
 run.lesson={tracked:27,checked:4,used:1,closed:0};
 run.selected[0].weekly={confirmed:true,discount:.08};
 Object.assign(run.selected[0].value,{watch:true,entries:1,hits72:1});
 attachPartialPreview(run,null);
 const store={getResearchRun:async()=>run,isPaused:async()=>false};
 assert.equal(mayConfirm(run,now),false);
 assert.notEqual(researchToken(run),manualToken);
 assert.doesNotMatch(JSON.stringify(confirmationKeyboard(run)),/Подтвердить|confirmplan/);
 const view=await planView({store,now,reader:()=>assert.fail('read only the saved analysis')});
 assert.doesNotMatch(JSON.stringify(view),/Подтвердить|confirmplan/);
 assert.match(view.text,/Автоподбор Black/);
 assert.match(view.text,/45,00 → 50,00/);
 assert.match(view.text,/№2 · Gift \/ Main .* · 1 пример/);
 assert.match(view.text,/проверено 4/);
 store.isPaused=async()=>true;
 store.getActiveResearchPlan=async()=>({id:run.id,status:'applying'});
 const paused=await planView({store,now});
 assert.deepEqual(paused.options,{});
 assert.match(paused.text,/на паузе/);
});

test('dashboard reports live slots independently from a rejected preview and preserves the successful update on failure',async()=>{
 const run=review();
 run.partialPreview={error:'Настройки изменились.'};
 const store={isPaused:async()=>true,isAutopilotEnabled:async()=>true,getResearchRun:async()=>run,
  getActiveResearchPlan:async()=>null,getReport:async()=>({status:'error',reason:'BUSY'}),
  getLastSuccessfulReport:async()=>({status:'completed',date:now})};
 const reader=async()=>({ok:true,autobuyEnabled:true,balance:70,rows:[{active:true},{active:false},{active:true}]});
 const status=await dashboard({store,reader});
 assert.match(status,/на паузе.*Авто по расписанию/);
 assert.match(status,/слоты 2\/3 · автобай включён/);
 assert.match(status,/Успешный пересчёт/);
 assert.match(status,/план не прошёл сверку/);
 assert.match(status,/Сбой пересчёта · BUSY/);
 assert.doesNotMatch(status,/подобрано|1\/2/);
 store.isAutopilotEnabled=async()=>false;
 const unavailable=await dashboard({store,reader:async()=>{throw Error('offline');}});
 assert.match(unavailable,/по согласованию/);
 assert.match(unavailable,/слоты сейчас недоступны/);
 assert.doesNotMatch(unavailable,/слоты \d+\/\d+/);
});
