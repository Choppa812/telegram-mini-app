import test from 'node:test';
import assert from 'node:assert/strict';
import {valuePick,selectValue,VALUE_VERSION,venueCosts} from './value-policy.js';
import {researchToken,confirmationText} from './research-confirmation.js';
import {assignResearchSlots} from './research-apply.js';
import {processResearchStep,researchDetails} from './portfolio-research.js';
import {applyPortfolioSlot} from './portfolio.js';
import {handlePaper,processPaperStep,startPaper,paperReport} from './paper-runner.js';
import {menuCommand,menuKeyboard} from './bot-menu.js';
import {readVariant} from './variants.js';

const row={collection:'Sample',model:'Winter',backdrop:'Black'};
const hour=3600000;
const now=Date.now();
const sales=[2,10,46,70,25,29,34,40,45].map((h,i)=>({
 slug:'Sample-'+(i+1),market:i<2?'tg':'portals',collectionName:'Sample',modelName:'Winter',backdropName:'Black',
 normalizedPrice:i===2?45:i===3?46:50,soldAt:new Date(now-h*hour).toISOString(),
}));
const history={ok:true,complete:true,day:{count:2,q1:50},week:{count:9,q1:50},sales,valueSales:sales,historyDays:30};
const books={ok:true,...row,rows:['tg','mrkt','onchain','portals'].map(market=>({market,floor:50,distinctNearFloor:2,listings:[]}))};
const slot={_id:'a'.repeat(24),portalsAutobuy:true,collectionName:'Sample',modelNames:['Winter'],backdropNames:['Black'],
  portalsAutobuyQuantity:1,portalsAutobuyMaxPrice:46,autobuyPortals:true,autobuyTg:true,autobuyTonnel:false,autobuyMrkt:true};
const profile={isAutobuyEnabled:true,tonBalance:100};
const opts={now,balance:100,cap:70};
const selected={...row,...valuePick(row,history,books,opts)};

test('a complete catalog run binds the displayed venue, costs, and type of evidence to the real approval',async()=>{
 const run={id:'r',status:'running',index:0,scope:'Black',slotTarget:1,slots:[slot],candidates:[row],
  fullCatalog:true,valuationVersion:VALUE_VERSION,balance:100,selected:[],rejected:[],qualified:[],coverage:[],
  peers:{Sample:[['Y',35],['Z',40]]}};
 const store={acquireCatalogLease:async()=>1,releaseCatalogLease:async()=>{},getResearchRun:async()=>run,saveResearchRun:async()=>{}};
 const status=await processResearchStep({run:'r',index:0},{store,send:async()=>{},variantReader:async(...args)=>{
  assert.equal(args.at(-1).valueHistory,true);return history;
 },marketReader:async()=>books,supplyReader:async()=>({Winter:123})});
 assert.equal(status,'completed');
 assert.equal(run.selected[0].value.market,'portals');
 assert.equal(run.selected[0].value.watch,false);
 assert.equal(run.selected[0].value.modelSupply,123);
 assert.match(researchDetails(run,0),/Portals/);
 assert.match(confirmationText(run),/реальные покупки/);
 assert.doesNotMatch(confirmationText(run),/прежним правилам/);
 assert.match(confirmationText({...run,valuationVersion:4,selected:[row]}),/прежним правилам/);
 for(const delta of [{market:'mrkt'},{watch:true},{sellFee:.05}]){
  const other=structuredClone(run);Object.assign(other.selected[0].value,delta);
  assert.notEqual(researchToken(run),researchToken(other));
 }
 assert.equal(valuePick(row,history,books,{...opts,venue:'mrkt'}).value,undefined);
 assert.equal(valuePick(row,history,{...books,rows:books.rows.slice(1)},opts).reason,'EXACT_MARKET_UNAVAILABLE');
 assert.throws(()=>venueCosts('{"portals":{"buyFee":-1}}'));
 const many=Array.from({length:7},(_,i)=>({...selected,collection:'Chill Flame',model:String(i)}));
 assert.equal(selectValue([selected,selected,...many,{...selected,backdrop:'Onyx Black'}],7).length,4);
});

test('approved value strategy cannot broaden a venue on write or accept a bad readback',async()=>{
 const portfolio=assignResearchSlots([selected],[slot]);
 assert.equal(portfolio[0].venue,'portals');
 for(const drift of [false,true]){
  const state=structuredClone(slot),events=[];
  const fetcher=async(url,request)=>{
   const path=new URL(url).pathname;
   if(request.method==='PUT'){
    events.push('update');const body=JSON.parse(request.body);
    assert.deepEqual([body.autobuyTg,body.autobuyPortals,body.autobuyMrkt,body.autobuyTonnel],[false,true,false,false]);
    assert.ok(body.portalsAutobuyMaxPrice<=selected.ceiling);
    Object.assign(state,body,{autobuyMrkt:drift});
   }
   const data=path.endsWith('/user/me')?profile:[state];
   return {ok:true,status:200,json:async()=>structuredClone(data)};
  };
  const operation=applyPortfolioSlot(1,'test',{portfolio,fetcher,allowManualActivation:true,allowApprovedReplacement:true,
   variantReader:async()=>history,marketReader:async()=>books,pause:async()=>{},beforeWrite:async()=>events.push('guard')});
  if(drift)await assert.rejects(operation,/PORTFOLIO_WRITE_NOT_VERIFIED/);
  else assert.equal((await operation).changed,true);
  assert.deepEqual(events,['guard','update']);
 }
});

test('short page coverage allows weekly analysis without representing it as 30 days',async()=>{
 const content=Array.from({length:20},(_,i)=>({...sales[0],number:i,soldAt:new Date(now-i*10*hour).toISOString()}));
 const data=await readVariant('Sample','Winter','Black','test',{now,valueHistory:true,includeSales:true,maxPages:1,
  fetcher:async()=>({ok:true,json:async()=>({content})})});
 assert.equal(data.historyDays,7);
 assert.equal(data.sales.length,17);
 assert.equal(data.complete,true);
});

function trial(){
 const queue=[],out=[],calls=[],slices=new Map();
 let time=now,job,state,paused=false,active=false;
 const store={isPaused:async()=>paused,acquirePaperLease:async()=>{if(active)return null;active=true;return 'lock';},
  releasePaperLease:async()=>{active=false;},paperSince:async()=>0,getPaperJob:async()=>job,getPaper:async()=>state,
  getResearchRun:async()=>({status:'completed',id:'r',finishedAt:now,selected:[row],valuationVersion:VALUE_VERSION}),
  savePaperJob:async j=>{job=j;},savePaperSlice:async(id,i,data)=>slices.set(id+i,data),
  readPaperSlices:async id=>[slices.get(id+0)],
  finishPaper:async next=>{assert.equal(paused,false);job=null;state=next;return 1;}};
 const deps={store,reader:async path=>{calls.push(path);return {ok:true,data:path==='/user/me'?profile:[slot]};},
  ownerId:'1',send:async text=>out.push(text),clock:()=>time,enqueue:async(topic,msg)=>{
    assert.equal(active,false);assert.equal(topic,'catalog-scan');assert.equal(msg.kind,'paper');queue.push(msg);
  },variantReader:async()=>history,marketReader:async()=>({...books,rows:books.rows.map(b=>({...b,observedAt:time,
   listings:b.market==='portals'?[{number:95,price:45},...(time>now?[{number:99,price:44}]:[])]:[]}))})};
 return {deps,queue,out,calls,state:()=>state,advance:()=>{time+=hour;},pause:()=>{paused=true;}};
}
const update=(text,id=1)=>({update_id:2,message:{text,chat:{type:'private',id:1},from:{id}}});
test('hidden observation sweeps run silently, only the private owner diagnostic can read results',async()=>{
 const t=trial(),{deps,queue,out,calls}=t;
 const label='Виртуальная торговля';
 assert.equal(menuCommand(label),label);
 assert.ok(!menuKeyboard('abc').keyboard.flat().some(b=>b.text===label));
 assert.equal(await handlePaper(update('/paperstart',2),deps),false);
 await handlePaper(update(label),deps);
 assert.equal(queue.length,0);assert.equal(calls.length,0);
 await handlePaper(update('/paperstart'),{...deps,now});
 assert.equal(queue.length,0);assert.equal(calls.length,0);
 assert.equal(await startPaper({...deps,now,source:'timer'}),'started');
 const first=queue.shift();
 await processPaperStep(first,deps);
 await processPaperStep(first,deps);
 assert.equal(t.state().iterations,1);
 for(const book of [t.state().baseline,t.state().proposed]){
  assert.ok(book.signals.length>0);assert.equal(book.open.length,0);
 }
 t.advance();
 assert.equal(await startPaper({...deps,now:now+hour,source:'timer'}),'started');
 await processPaperStep(queue.shift(),deps);
 assert.equal(t.state().iterations,2);
 for(const book of [t.state().baseline,t.state().proposed]){
  assert.equal(book.open.length,1);
  assert.equal(book.open[0].entryNano,44e9);assert.equal(book.cashNano,54.68e9);
 }
 assert.match(await paperReport(deps.store),/Срезов 2/);
 assert.equal(out.length,0);
 assert.equal(await handlePaper(update('/paper',2),deps),false);
 assert.equal(out.length,0);
 assert.equal(await handlePaper(update('/paper'),deps),true);
 assert.match(out.at(-1),/Срезов 2/);
 assert.deepEqual(calls,['/user/me','/user/subscriptions','/user/me','/user/subscriptions']);
});
test('a pause before queue delivery prevents both simulation and real actions',async()=>{
 const t=trial();
 await startPaper({...t.deps,now});t.pause();
 await processPaperStep(t.queue.shift(),t.deps);
 assert.equal(t.state(),undefined);
 assert.equal(await startPaper(t.deps),'paused');
 assert.match(await paperReport(t.deps.store),/на паузе/);
});

test('only the simulation may study slower serial turnover with 30 days of evidence',async()=>{
 const thin=[2,18,37,44,74,201,333,421,510].map((h,i)=>({...sales[i],market:'portals',normalizedPrice:50,
  soldAt:new Date(now-h*hour).toISOString()}));
 const stats={...history,valueSales:thin};
 assert.equal(valuePick(row,stats,books,opts).reason,'INSUFFICIENT_UNIQUE_SALES');
 const study={...opts,paperStudy:true};
 assert.equal(valuePick(row,{...stats,historyDays:14},books,study).value,undefined);
 assert.equal(valuePick(row,{...stats,valueSales:thin.slice(0,7)},books,study).value,undefined);
 const candidate={...row,...valuePick(row,stats,books,study)};
 assert.ok(candidate.value.paperOnly);
 assert.throws(()=>assignResearchSlots([candidate],[slot]),/PAPER_ONLY/);
 await assert.rejects(applyPortfolioSlot(1,'test',{portfolio:[{slot:1,...candidate}],beforeWrite:async()=>{}}),/PAPER_ONLY/);
 const t=trial();
 await startPaper({...t.deps,now});
 await processPaperStep(t.queue.shift(),{...t.deps,variantReader:async()=>stats});
 assert.match(await paperReport(t.deps.store),/по расширенной истории 1/);
});

test('zero eligible paper bids include the actual exclusion count without inventing fills',async()=>{
 const t=trial();
 await startPaper({...t.deps,now});
 await processPaperStep(t.queue.shift(),{...t.deps,variantReader:async()=>({...history,valueSales:sales.slice(0,2)})});
 assert.equal(t.state().proposed.signals.length,0);
 assert.match(await paperReport(t.deps.store),/мало разных экземпляров — 1/);
});
