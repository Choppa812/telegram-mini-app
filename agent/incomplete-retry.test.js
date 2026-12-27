import test from 'node:test';
import assert from 'node:assert/strict';
import {processResearchStep,startResearch} from './portfolio-research.js';
import {scanCatalog} from './catalog-scan.js';

const clone=x=>JSON.parse(JSON.stringify(x));
const item=model=>({model,backdrop:'Black',distinctWeek:8,week:{count:8},day:{count:2},discovery:{latest:Date.now(),low:20}});
const response=(name,total,error,combinations=[])=>({startedAt:new Date().toISOString(),catalogTotal:total,
 collections:[{collection:name,complete:!error,error,combinations}]});

async function fixture(scan,{scheduled=false}={}){
 let run=null,paused=false;
 const sent=[],queue=[],calls=[],variants=[],keys=new Set();
 const store={acquireCatalogLease:async()=>1,releaseCatalogLease:async()=>{},isPaused:async()=>paused,
  getResearchRun:async()=>clone(run),saveResearchRun:async r=>{run=clone(r);},
  isAutopilotEnabled:async()=>true,getActiveResearchPlan:async()=>({id:'stable',status:'completed',rows:[]}),
  saveActiveResearchPlan:async()=>assert.fail('never publish while incomplete')};
 const deps={store,key:'mock',send:async text=>sent.push(text),
  enqueue:async(_,message,options)=>{
   if(!keys.has(options.idempotencyKey))queue.push({message,options});
   keys.add(options.idempotencyKey);
  },
  accountReader:async path=>({ok:true,data:path==='/user/me'?{tonBalance:100,isAutobuyEnabled:true}:[{_id:'a',portalsAutobuy:false}]}),
  scan:async(key,options)=>{calls.push([options.offset,options.maxPages]);return scan(key,options,calls.length);},
  variantReader:async(collection,model)=>{variants.push([collection,model]);return {ok:false,complete:false};},
  marketReader:async()=>assert.fail('no complete exact history'),supplyReader:async()=>assert.fail('no complete exact history')};
 await startResearch({...deps,all:true,scheduledDay:scheduled?new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Moscow'}).format(new Date()):undefined});
 const next=async(message=queue.shift().message)=>processResearchStep(message,deps);
 return {get run(){return run;},queue,calls,sent,variants,next,deps,paused:v=>{paused=v;},drain:async()=>{
  for(let i=0;queue.length;i++){assert.ok(i<20,'bounded queue');await next();}
 }};
}
test('model groups cover only the requested Black models, queue replay is idempotent and all groups must finish',async()=>{
 const names=['A','B','C','D','E','F','G'];
 const seen=[];
 const f=await fixture((key,options)=>scanCatalog(key,{...options,pause:async()=>{},fetcher:async(url,opt)=>{
  const json=async data=>({ok:true,status:200,json:async()=>data});
  if(url.pathname.endsWith('/gift/collections'))return json([{name:'Busy'}]);
  if(!opt.body)return json({name:'Busy',models:names.map(name=>({name})),backdrops:[{name:'Black'}]});
  const body=JSON.parse(opt.body);if(!body.models)return {ok:false,status:400};
  assert.deepEqual(body.backdrops,['Black']);seen.push(...body.models);
  const content=Array.from({length:8},(_,i)=>({_id:body.models[0]+i,collectionName:'Busy',modelName:body.models[0],
   backdropName:'Black',number:i+1,soldAt:new Date(options.now-3600000*(i+1)).toISOString(),market:'mrkt',normalizedPrice:45}));
  return json({content,page:{number:0,totalElements:8}});
 }}));
 await f.next();
 const msg=f.queue[0].message;
 await f.next();assert.equal(f.run.partition.end,5);assert.equal(f.run.coverage.length,0);
 await f.next(msg);assert.equal(seen.length,5);assert.equal(f.run.candidates.length,0);
 await f.drain();
 assert.deepEqual(seen,names);assert.equal(f.run.coverage[0].partitionModels,7);
 assert.equal(f.run.coverage[0].observedSales,16);assert.equal(f.run.coverage[0].complete,true);
 assert.equal(f.variants.length,2);
});
test('a changing model dictionary cannot silently truncate history',async()=>{
 const f=await fixture((_,opts,n)=>{
  if(n===1)return response('Busy',1,'READ_HTTP_400');
  const r=response('Busy',1,null,[item('invalid')]);
  Object.assign(r.collections[0],{observedSales:2,pages:1,partition:opts.modelOffset?
    {start:1,end:2,names:['A','C']}:{start:0,end:1,names:['A','B']}});
  return r;
 });
 await f.drain();
 assert.equal(f.run.coverage[0].complete,false);assert.equal(f.run.coverage[0].error,'CATALOG_CHANGED');
 assert.equal(f.variants.length,0);assert.equal(f.run.partition,undefined);
});
test('only the incomplete index is retried and partial names do not reach candidate selection',async()=>{
 const f=await fixture((_,{offset},n)=>offset===0?response('A',3):
   offset===1?response('B',3,n===2?'READ_HTTP_503':null,[item(n===2?'discard':'valid')]):response('C',3));
 await f.next();
 const firstB=f.queue[0].message;
 await f.next();
 assert.equal(f.run.coverage.length,1);assert.equal(f.run.candidates.length,0);
 assert.equal(f.run.discoveryIndex,1);assert.equal(f.sent.length,0);
 assert.equal(f.queue[0].message.discoveryAttempt,1);assert.ok(f.queue[0].options.delaySeconds>0);
 await f.next(firstB); // replaying an earlier message cannot consume the next attempt
 assert.equal(f.calls.length,2);assert.equal(f.queue.length,1);
 await f.drain();
 assert.deepEqual(f.calls,[[0,60],[1,60],[1,60],[2,60]]);
 assert.deepEqual(f.variants,[['B','valid']]);
 assert.equal(f.run.coverage.filter(c=>c.complete).length,3);
 assert.equal(f.run.coverage[1].attempts,2);assert.equal(f.run.retryIndices,undefined);
 assert.equal(f.run.discoveryRetry,undefined);assert.equal(f.sent.length,1);
});
test('a busy collection crossing the 60-page limit gets a fresh longer scan before finalization',async()=>{
 const now=Date.now();
 const f=await fixture((key,options)=>scanCatalog(key,{...options,now,pause:async()=>{},fetcher:async(url,init)=>{
  const page=init.body?JSON.parse(init.body).page:undefined;
  const content=Array.from({length:page<61?20:0},(_,i)=>({_id:String(page*20+i),soldAt:new Date(now-1000000-page*10000-i).toISOString(),
    normalizedPrice:20,modelName:'Rare',backdropName:'Black',market:'mrkt',number:page*20+i+1}));
  return {ok:true,status:200,json:async()=>page==null?[{name:'Busy'}]:{content}};
 }}));
 await f.next();
 assert.equal(f.run.status,'discovering');assert.equal(f.sent.length,0);assert.equal(f.run.coverage.length,0);
 await f.drain();assert.deepEqual(f.calls,[[0,60],[0,100]]);
 assert.equal(f.run.coverage[0].observedSales,1220);assert.equal(f.run.coverage[0].complete,true);
 assert.deepEqual(f.variants,[['Busy','Rare']]);assert.equal(f.sent.length,1);
});
test('two failed retries produce one incomplete checkpoint, no partial candidate or automatic publication',async()=>{
 const f=await fixture(()=>response('Busy',1,'PAGE_LIMIT_REACHED',[item('cannot qualify')]),{scheduled:true});
 await f.drain();
 assert.deepEqual(f.calls,[[0,60],[0,100],[0,140]]);
 assert.equal(f.sent.length,1);assert.equal(f.run.coverage.length,1);
 assert.equal(f.run.coverage[0].error,'PAGE_LIMIT_REACHED');assert.equal(f.run.coverage[0].attempts,3);
 assert.equal(f.run.coverage[0].complete,false);assert.equal(f.run.qualified.length,0);
 assert.equal(f.run.automatic,true);assert.equal(f.run.previewOnly,false);assert.equal(f.run.retryIndices,undefined);
});
test('catalog transport failures and queue restart are bounded, pause suppresses work',async()=>{
 const f=await fixture((_,opts,n)=>{if(n<3)throw Error('private data');return response('Recovered',1);});
 await f.next();assert.equal(f.run.discoveryRetry.error,'READ_FAILED');
 f.paused(true);await f.next();assert.equal(f.calls.length,1);assert.equal(f.sent.length,0);
 f.paused(false);
 await startResearch({...f.deps,all:true});
 assert.equal(f.queue[0].message.discoveryAttempt,1);await f.drain();
 assert.equal(f.calls.length,3);assert.equal(f.run.coverage[0].complete,true);assert.equal(f.sent.length,1);
 assert.doesNotMatch(JSON.stringify(f.run),/private data/);
});
test('a changed name, duplicate or catalog size cannot repair the wrong checkpoint',async()=>{
 for(const bad of [response('Other',2),response('First',2),response('Second',3)]){
  const f=await fixture((_,opts,n)=>n===1?response('First',2):n===2?response('Second',2,'READ_FAILED'):bad);
  await f.drain();
  assert.equal(f.calls.length,4);assert.equal(f.run.discoveryTotal,2);assert.equal(f.run.coverage[1].collection,'Second');
  assert.equal(f.run.coverage[1].error,'CATALOG_CHANGED');assert.equal(f.run.coverage[1].complete,false);
 }
});
test('preview repair validates original coverage names and skips all unaffected collections',async()=>{
 const f=await fixture((_,opts,n)=>n===1?response('Incorrect',133):response('Known',133));
 const prior=f.run;
 Object.assign(prior,{discoveryIndex:19,retryIndices:[19],retryCursor:0,discoveryTotal:133,
  coverage:Array.from({length:133},(_,i)=>i===19?{collection:'Known',error:'PAGE_LIMIT_REACHED',complete:false}:{collection:'Other '+i,complete:true})});
 await f.deps.store.saveResearchRun(prior);
 f.queue[0].message.discoveryIndex=19;await f.drain();
 assert.deepEqual(f.calls,[[19,100],[19,100]]);
 assert.equal(f.run.coverage.filter(c=>c.complete).length,133);
 assert.equal(f.run.coverage[19].collection,'Known');assert.equal(f.run.previewOnly,true);
 assert.equal(f.sent.length,1);
});
test('failure to read the initial directory never masquerades as a successful catalog',async()=>{
 const f=await fixture(()=>{throw Error('network details');},{scheduled:true});
 await f.drain();assert.equal(f.calls.length,3);
 assert.equal(f.run.coverage[0].error,'READ_FAILED');assert.equal(f.run.coverage[0].complete,false);
 assert.equal(f.run.discoveryTotal,null);assert.equal(f.sent.length,1);
});
test('pre-existing scans do not implicitly gain new retry behavior',async()=>{
 const f=await fixture(()=>response('Old',1,'READ_FAILED'));
 const prior=f.run;delete prior.catalogReadVersion;
 await f.deps.store.saveResearchRun(prior);await f.drain();
 assert.equal(f.calls.length,1);assert.equal(f.run.coverage[0].error,'READ_FAILED');
});
