import test from 'node:test';
import assert from 'node:assert/strict';
import {purchaseSummary} from './trades.js';
import {advancePaper} from './paper-trading.js';
import {handlePaper,paperReport} from './paper-runner.js';

const trade=Object.freeze({slug:'Gift-1',price:20e9,fee:.75e9,cashback:.1e9,cost:20.65e9,
 market:'portals',model:'Ace',backdrop:'Black'});
const quote=Object.freeze({market:'portals',count:5,price:25e9});
const card=(q=quote,costs={},t=trade)=>purchaseSummary(t,q,undefined,JSON.stringify(costs));

test('a same-venue card separates paid cost and estimated resale without writing profit',()=>{
 const text=card();
 assert.match(text,/Себестоимость 20,65 TON/);
 assert.match(text,/кэшбэк 0,1 TON/);
 assert.match(text,/Ориентир на Portals — 25 TON до комиссии/);
 assert.match(text,/21,08 TON/);
 assert.match(text,/Расчётный результат \+3,85 TON/);
 assert.match(text,/Оценочная комиссия продажи 2%/);
 assert.equal(trade.profit,undefined);
 assert.ok(text.length<420);
});

test('configured fees and fixed expenses adjust both the minimum ask and losses',()=>{
 const text=card({...quote,price:19e9},{portals:{sellFee:.04,transfer:.25}});
 assert.match(text,/21,78 TON/);
 assert.match(text,/Расчётный результат -2,66 TON/);
 assert.match(text,/ниже безубыточности/);
 assert.match(text,/4% · прочие расходы 0,25 TON/);
 assert.doesNotMatch(text,/Оценочная комиссия/);
 const flat={portals:{sellFee:0,transfer:0}};
 assert.match(card(quote,flat),/Безубыток на Portals от 20,65 TON/);
 assert.match(card(quote,flat,{...trade,cost:20.65e9+1}),/Безубыток на Portals от 20,66 TON/);
});

test('insufficient data, unknown cost or cross-market transfer never imply earned profit',()=>{
 const other=card({...quote,market:'mrkt'});
 assert.match(other,/Ориентир на MRKT/);
 assert.match(other,/Безубыток на Portals/);
 assert.match(other,/стоимость перевода/);
 assert.doesNotMatch(other,/Расчётный результат/);
 const unknown=card(quote,{},{...trade,cost:null,fee:null});
 assert.doesNotMatch(unknown,/Безубыток|Расчётный результат/);
 assert.match(unknown,/уточнить расходы/);
 for(const result of [card(null),card({...quote,count:1})]){
  assert.match(result,/мало данных/);
  assert.match(result,/Безубыток на Portals/);
  assert.doesNotMatch(result,/Расчётный результат/);
 }
 for(const result of [card(quote,{portals:{blocked:true}}),purchaseSummary(trade,quote,undefined,'bad')]){
  assert.match(result,/Покупка подтверждена/);
  assert.doesNotMatch(result,/Безубыток|Расчётный результат/);
 }
});

const now=Date.now();
const bid={market:'portals',collection:'Gift',model:'Ace',backdrop:'Black',price:10,slot:'1'};
const state=advancePaper(null,{id:'t',now,balance:30,baseline:[bid],proposed:[
 {...bid,paperOnly:true,entries:0,week:5,day:0,tier:'reserve'},
 {...bid,model:'Two',slot:'2',paperOnly:true,entries:2,week:6,day:1},
]});
const command=(text,from=1)=>({update_id:3,message:{text,chat:{type:'private',id:1},from:{id:from}}});
const store={getPaper:async()=>state,getPaperJob:async()=>null,isPaused:async()=>false};
test('old virtual buttons and commands are silent without any reads, jobs or reports',async()=>{
 const messages=[];
 const deps={store:{},ownerId:'1',send:async text=>messages.push(text)};
 for(const text of ['Виртуальная торговля','Виртуальные ставки','/paperstart','/paperdetails','/paperall','/paperplan','/paperall@GiftPriceControl812_bot']){
  assert.equal(await handlePaper(command(text),deps),true);
 }
 assert.equal(await handlePaper(command('/paper',2),deps),false);
 assert.equal(await handlePaper(command('/dashboard'),deps),false);
 assert.equal(messages.length,0);
 await handlePaper(command('/paper@GiftPriceControl812_bot'),{...deps,store});
 assert.equal(messages.length,1);
 assert.match(messages[0],/Срезов 1/);
 assert.doesNotMatch(messages[0],/\/paperall|\/paperplan/);
});

test('owner diagnostic retains the previous result during a sweep or pause without loading raw slices',async()=>{
 const job={phase:'catalog',startedAt:now,slotCount:32,universe:{index:7,names:Array(133),models:32,
  traded:4,shortlist:[],incomplete:[],missing:[],notify:true}};
 const active={...store,getPaperJob:async()=>job};
 const progress=await paperReport(active,now);
 assert.match(progress,/Коллекции 7\/133/);
 assert.match(progress,/Ниже результат предыдущего обхода/);
 assert.match(progress,/Срезов 1/);
 assert.doesNotMatch(progress,/Итог пришлю/);
 const paused=await paperReport({...active,isPaused:async()=>true},now+2*86400000);
 assert.match(paused,/на паузе/);
 assert.match(paused,/старше суток/);
 assert.doesNotMatch(paused,/Коллекции 7\/133/);
});
