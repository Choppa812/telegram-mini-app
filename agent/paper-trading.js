// Pure forward simulation. This module has no account, storage or Telegram client.
import { createHash } from 'node:crypto';
import { giftSerial } from './value-strategy.js';

const DAY = 86_400_000;
const NANO = 1_000_000_000;
const MAX_SEEN = 8192;
const amount = value => {
  if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return null;
  const result = Math.round(Number(value) * NANO);
  return Number.isSafeInteger(result) && result >= 0 ? result : null;
};
const fee = (value, rate) => Math.ceil(value * rate);
const fingerprint = fields => createHash('sha256').update(JSON.stringify(fields)).digest('base64url').slice(0,20);
const instrument = row => JSON.stringify([row.collection,row.model,row.backdrop]);
const venue = row => JSON.stringify([row.collection,row.model,row.backdrop,row.market]);
const slotCount = rows => new Set(rows.map(row=>row.slot)).size;
const cleanName = name => typeof name==='string' && !!name.trim() && name.length<=100 && !/[\p{C}]/u.test(name);

function route(row) {
  const market = typeof row?.market==='string' ? row.market.toLowerCase() : '';
  if (!cleanName(row?.collection) || !cleanName(row?.model) || row.backdrop!=='Black' ||
      !['tg','telegram','mrkt','portals'].includes(market)) return null;
  return {collection:row.collection,model:row.model,backdrop:row.backdrop,market:market==='tg'?'telegram':market};
}

function signal(row, now) {
  const target=route(row);
  const slot = String(row?.slot??'');
  if (!target || !cleanName(slot) || row.blocked===true) return null;
  const {buyFee=.03,sellFee=.02,transfer=0,delayHours=0}=row;
  if (![buyFee,sellFee].every(rate=>Number.isFinite(rate)&&rate>=0&&rate<1) ||
      !Number.isFinite(delayHours)||delayHours<0) return null;
  const limit=amount(row.price), fixed=amount(transfer);
  if (!(limit>0)||fixed===null) return null;
  const cost=limit+fee(limit,buyFee)+fixed;
  // Freeze the baseline exit before a possible bargain appears. Never infer
  // an exit from the highest or most profitable subsequent transaction.
  const exit=amount(row.exit??(Math.ceil((cost+1.5*NANO)/(1-sellFee)/(NANO/100))/100));
  if (!(exit>0) || !Number.isSafeInteger(cost)) return null;
  const counts=[row.day,row.week,row.entries];
  const evidence=row.paperOnly===true&&counts.every(n=>Number.isSafeInteger(n)&&n>=0)&&row.day<=row.week&&row.entries<=row.week?
    {day:row.day,week:row.week,entries:row.entries}:{};
  return {...target,slot,price:limit/NANO,exit:exit/NANO,buyFee,sellFee,transfer:fixed/NANO,...evidence,
    delayHours,watch:row.watch===true,paperOnly:row.paperOnly===true,tier:row.tier,armedAt:now};
}

function wallet(cashNano) {
  return {cashNano,signals:[],open:[],recent:[],closed:0,profitNano:0,withinDay:0,withinThreeDays:0,
    totalHoldMs:0,skippedBalance:0,watchEntries:0,invalid:0,risks:0};
}

function replaceSignals(book, rows, now) {
  if (rows===undefined) return;
  if (!Array.isArray(rows)) throw Error('INVALID_PAPER_SIGNALS');
  const busy=new Set(book.open.map(row=>row.slot));
  const seen=new Set();
  book.signals=[];
  book.invalid=0;
  for (const raw of rows) {
    const row=signal(raw,now);
    if (!row) {book.invalid++;continue;}
    const key=JSON.stringify([row.slot,venue(row)]);
    if (busy.has(row.slot)||seen.has(key)) continue;
    seen.add(key);
    book.signals.push(row);
  }
}

function normalizeEvent(raw, listing, now) {
  const target=route(raw);
  if (!target||raw.currency&&!['ton','gram'].includes(String(raw.currency).toLowerCase())) return null;
  const serial=giftSerial(raw);
  const at=listing?raw.observedAt:Date.parse(raw.soldAt);
  const priceNano=amount(listing?raw.price:raw.normalizedPrice);
  if (!serial || !Number.isSafeInteger(at) || at<=0 || at>now || !(priceNano>0)) return null;
  // The listings service may expose the slug while sales have only a serial.
  const suffix=/(?:-|^serial:)(\d+)$/.exec(serial);
  const gift=fingerprint([target.collection,suffix?'serial:'+suffix[1].replace(/^0+(?=\d)/,''):serial]);
  return {at,listing,priceNano,route:venue(target),gift,key:fingerprint([target.market,gift])};
}

// A previously seen serial is eligible only when its price crossed the
// SAME frozen bid. Keep only the preceding sweep's above-limit serials, by
// exact venue and instrument. A missing quote leaves no evidence of a cut.
function rememberAsks(books,quotes){
  const routes=new Map();
  for(const ask of quotes.values()){
    if(!routes.has(ask.route))routes.set(ask.route,[]);
    routes.get(ask.route).push(ask);
  }
  for(const book of books)for(const order of book.signals){
    const limit=amount(order.price);
    order.aboveLimit=(routes.get(venue(order))??[]).filter(ask=>ask.priceNano>limit).map(ask=>ask.key);
  }
}

function enter(book,event,bought,known,prior,resuming) {
  if (bought.has(event.gift)) return;
  for(const order of book.signals) {
    const limit=amount(order.price);
    if(event.at<=order.armedAt || event.route!==venue(order) || event.priceNano>limit) continue;
    const cut=prior?prior.route===event.route&&prior.at<event.at&&prior.priceNano>limit:
      !resuming&&order.aboveLimit?.includes(event.key);
    if(known&&!cut)continue;
    if(cut)book.observations.cuts++;
    const costNano=event.priceNano+fee(event.priceNano,order.buyFee)+amount(order.transfer);
    if(costNano>book.cashNano){book.skippedBalance++;return;}
    book.cashNano-=costNano;
    if(cut)book.observations.cutEntries++;
    if(order.watch)book.watchEntries++;
    const {aboveLimit,...position}=order;
    book.open.push({...position,entryAt:event.at,entryNano:event.priceNano,gift:event.gift,costNano,witness:null,belowCost:[]});
    // A single subscription may be enabled on several venues, but buys only once.
    book.signals=book.signals.filter(row=>row.slot!==order.slot);
    bought.add(event.gift);
    return;
  }
}

// A completed market sale can indicate a reachable bid between checks.
// It is not a listing, nor proof that this account could have acquired it.
// One sale counts once per strategy even if multiple slots match.
function observeBid(book,event,bought){
  if(event.at<=book.observations.since||bought.has(event.gift))return;
  const orders=book.signals.filter(order=>event.at>order.armedAt&&event.route===venue(order));
  if(!orders.length)return;
  book.observations.sales++;
  if(orders.some(order=>event.priceNano<=amount(order.price)))book.observations.inLimit++;
}

function observeExit(book,event,bought,now) {
  if(bought.has(event.gift))return;
  for(const [index,position] of book.open.entries()){
    if(event.at<=position.entryAt||event.route!==venue(position))continue;
    // Measure downside during a resale lock as well. A pair of low prints
    // is a warning, not a fictional loss or a reason to release the cash.
    if(event.at>=now-3*DAY&&event.priceNano-fee(event.priceNano,position.sellFee)<position.costNano){
      position.belowCost=[{gift:event.gift,at:event.at},...(position.belowCost??[]).filter(row=>row.gift!==event.gift)].slice(0,2);
    }
    if(event.at-position.entryAt<position.delayHours*3_600_000 || event.priceNano<amount(position.exit))continue;
    if(!position.witness){
      position.witness=event.gift;
      return;
    }
    if(position.witness===event.gift)return;
    const gross=amount(position.exit);
    const proceeds=gross-fee(gross,position.sellFee);
    const profitNano=proceeds-position.costNano;
    const hold=event.at-position.entryAt;
    book.profitNano+=profitNano;
    book.closed++;
    if(hold<=DAY)book.withinDay++;
    if(hold<=3*DAY)book.withinThreeDays++;
    book.totalHoldMs+=hold;
    book.open.splice(index,1);
    book.recent.unshift({...position,closedAt:event.at,profitNano});
    book.recent.length=Math.min(book.recent.length,3);
    return proceeds; // A comparable sale cannot justify closing several positions.
  }
}

// Each observation is applied to the PREVIOUS decisions. Only after settling
// those events do we arm this observation's proposals. The two books never
// share cash and synthetic proceeds are never deposited in the real account.
export function advancePaper(state,{id,now,balance,baseline,proposed,listings=[],sales=[],since=0,paused=false}){
  if(paused)return state;
  if(!cleanName(id)||!Number.isSafeInteger(now)||now<=0)throw Error('INVALID_PAPER_SNAPSHOT');
  if(state&&(state.ids.includes(id)||now<state.lastAt))return state;
  const startNano=state?.startNano??amount(balance);
  if(startNano===null)return null;
  const next=state?structuredClone(state):{
    startedAt:now,startNano,iterations:0,ids:[],seen:[],baseline:wallet(startNano),proposed:wallet(startNano),
  };
  const resumed=Math.max(next.startedAt,state?.resumed??0,Number.isSafeInteger(since)?since:0);
  const previous=Math.max(state?.lastAt??now,resumed);
  const resuming=state&&resumed>(state.resumed??state.startedAt);
  next.resumed=resumed;
  const books=[next.baseline,next.proposed];
  for(const book of books)book.observations??={since:previous,cuts:0,cutEntries:0,sales:0,inLimit:0};
  // Different markets are polled at different times in one sweep. An early
  // market may report sales from the tail of the previous sweep only now.
  const through={...state?.through};
  const pending=[0,0];
  const seen=new Set(next.seen);
  const quotes=new Map();
  const events=[];
  const observed={listings:0,sales:0,invalid:0};
  for(const [rows,isListing] of [[listings,true],[sales,false]]){
    for(const row of rows){
      const event=normalizeEvent(row,isListing,now);
      if(!event){observed.invalid++;continue;}
      if(isListing&&event.at<=previous){
        seen.add(event.key);
        // The very first sweep may seed prices, but cannot fill a bid.
        // A replay of an old quote in any later sweep must never re-arm it.
        if(!state){
          const prior=quotes.get(event.key);
          if(!prior||prior.at<event.at||prior.at===event.at&&prior.priceNano>event.priceNano)quotes.set(event.key,event);
        }
        continue;
      }
      if(!isListing&&event.at<=Math.max(resumed,state?.through?.[event.route]??previous))continue;
      events.push(event);
    }
  }
  // At equal timestamps use the cheapest available ask first, and do not
  // fund a purchase from a simultaneous exit.
  events.sort((a,b)=>a.at-b.at||Number(b.listing)-Number(a.listing)||a.priceNano-b.priceNano||a.key.localeCompare(b.key));
  const bought=books.map(book=>{
    const serials=new Set(book.filled);
    for(const row of [...book.open,...book.recent])serials.add(row.gift);
    return serials;
  });
  const saleEvents=new Set();
  for(const event of events){
    if(event.listing){
      const prior=quotes.get(event.key);
      if(prior?.at===event.at)continue; // sorted lowest first at equal timestamps
      quotes.set(event.key,event);
      const known=seen.delete(event.key);
      seen.add(event.key);
      if(!known)observed.listings++;
      books.forEach((book,i)=>enter(book,event,bought[i],known,prior,resuming));
    }else{
      const key=event.key+':'+event.at;
      if(saleEvents.has(key))continue;
      saleEvents.add(key);
      through[event.route]=event.at;
      observed.sales++;
      books.forEach((book,i)=>{
        observeBid(book,event,bought[i]);
        const proceeds=observeExit(book,event,bought[i],now)??0;
        // Never retroactively make late proceeds available to other bids.
        if(event.at<=previous)pending[i]+=proceeds;
        else book.cashNano+=proceeds;
      });
    }
  }
  replaceSignals(next.baseline,baseline,now);
  replaceSignals(next.proposed,typeof proposed==='function'?proposed(next.proposed):proposed,now);
  rememberAsks(books,quotes);
  next.through={};
  for(const [index,book] of books.entries()){
    book.cashNano+=pending[index];
    book.filled=[...bought[index]].slice(-MAX_SEEN);
    for(const row of [...book.open,...book.signals])next.through[venue(row)]=through[venue(row)]??now;
    for(const row of book.open)row.belowCost=(row.belowCost??[]).filter(item=>item.at>=now-3*DAY);
    book.risks=book.open.filter(row=>row.belowCost.length>=2).length;
  }
  next.seen=[...seen].slice(-MAX_SEEN);
  next.ids=[...next.ids.slice(-127),id];
  next.lastAt=now;
  next.iterations++;
  next.observed=observed;
  return next;
}

export function paperTargets(state){
  if(!state)return [];
  const tracked=new Map();
  for(const book of [state.baseline,state.proposed]){
    for(const row of [...book.open,...book.signals]){
      tracked.set(instrument(row),{collection:row.collection,model:row.model,backdrop:row.backdrop});
    }
  }
  return [...tracked.values()];
}

const num=new Intl.NumberFormat('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:4});
const time=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'});
const money=nano=>num.format(nano/NANO);
const name=row=>[row.collection,row.model].map(s=>s.length>30?[...s].slice(0,25).join('')+'…':s).join(' / ')+' · '+row.market;
const duration=ms=>(ms/3_600_000).toLocaleString('ru-RU',{maximumFractionDigits:1})+' ч';

function bookText(book,title,now){
  const metrics=book.observations;
  const locked=book.open.reduce((sum,row)=>sum+row.costNano,0);
  const stale=book.open.filter(row=>now-row.entryAt>3*DAY).length;
  const count=book.closed+book.open.length;
  const watch=slotCount(book.signals.filter(row=>row.watch));
  const extended=slotCount(book.signals.filter(row=>row.tier==='extended'||!row.tier&&row.paperOnly));
  const trial=slotCount(book.signals.filter(row=>row.tier==='reserve'));
  return [
    title,
    `Активных слотов ${slotCount(book.signals)}${watch?' (из них в резерве '+watch+')':''}. Покупок ${count}, открыто ${book.open.length}, закрыто ${book.closed}.`,
    metrics?`Уценок до лимита — ${metrics.cuts}, из них виртуальных покупок — ${metrics.cutEntries}. Продаж рынка в лимите — ${metrics.inLimit} из ${metrics.sales} по активным ставкам.`:null,
    extended?`Из них по расширенной истории ${extended}. Только для симуляции, минимум 4 разных номера за неделю и 8 за месяц.`:null,
    trial?`Тестовых ставок ${trial}. У них меньше подтверждений спроса. В реальный план их переносить нельзя.`:null,
    `Свободно ${money(book.cashNano)} TON, в подарках по себестоимости ${money(locked)} TON.`,
    count?`Закрыто за 24 ч — ${book.withinDay}, за 72 ч — ${book.withinThreeDays}. Открыты дольше 72 ч — ${stale}.`:null,
    book.closed?`Расчётный результат закрытых сделок ${money(book.profitNano)} TON. Среднее время до закрытия ${duration(book.totalHoldMs/book.closed)}.`:null,
    book.watchEntries?`Покупок из резерва ${book.watchEntries}.`:null,
    book.skippedBalance?`Пропущено из-за занятого баланса ${book.skippedBalance}.`:null,
    book.invalid?`Сигналов без корректных условий ${book.invalid}.`:null,
    book.open.length?`Под риском ${book.risks} из ${book.open.length} (два других экземпляра проданы ниже безубыточности после входа за последние 72 ч).`:null,
    ...book.open.slice().sort((a,b)=>b.belowCost.length-a.belowCost.length).slice(0,2).map(row=>`• ${row.belowCost.length>=2?'Риск':'Открыт'} ${name(row)}. Себестоимость ${money(row.costNano)}, цель ${num.format(row.exit)} TON. Ждём ${duration(now-row.entryAt)}.`),
    ...book.recent.slice(0,1).map(row=>`• Закрыт ${name(row)}. Результат ${money(row.profitNano)} TON.`),
  ].filter(Boolean);
}

export function paperText(state){
  if(!state)return 'Виртуальная торговля ждёт первого среза с балансом и ставками. Реальные слоты не меняются.';
  const {startedAt,lastAt,baseline,proposed,observed}=state;
  const days=Math.floor((lastAt-startedAt)/DAY);
  const top=new Map();
  for(const signal of proposed.signals)if(!top.has(signal.slot))top.set(signal.slot,signal);
  const lines=[
    'Виртуальная торговля · Black',
    `Старт ${time.format(startedAt)} МСК. Обновлено ${time.format(lastAt)} МСК. Срезов ${state.iterations}.`,
    `Каждая стратегия начала с ${money(state.startNano)} TON. ${days<14?'До первого сравнения ещё '+(14-days)+' дн.':'Прошло '+days+' дн. Учитывайте открытые позиции.'}`,
    ...(days>=14&&baseline.closed&&proposed.closed?
      [`Разница результатов закрытых сделок (новая минус действующая) ${money(proposed.profitNano-baseline.profitNano)} TON.`]:[]),
    '',...bookText(baseline,'Действующие ставки · симуляция',lastAt),
    '',...bookText(proposed,'Новая стратегия · симуляция',lastAt),
    ...(top.size?['','Среди активных ставок новой стратегии',
      ...[...top.values()].slice(0,3).map(row=>`• ${name(row)} до ${num.format(row.price)} TON${row.tier==='reserve'?' · тест':row.watch?' · резерв':''}${row.tier==='extended'?' · 30 дней':''}`)]:
      ['',proposed.open.length?'Ждём подтверждения спроса на открытые позиции.':'Нет активных виртуальных ставок новой стратегии.']),
    '',
    state.iterations===1?'Первый срез задаёт ставки. История до старта не используется для исполнения.':
      `В последнем срезе новых объявлений ${observed.listings}, продаж ${observed.sales}, непригодных записей ${observed.invalid}.`,
    ...(baseline.observations?[`Уценки и продажи в лимите считаются с ${time.format(baseline.observations.since)} МСК. Продажи рынка сами по себе не засчитываются как покупки.`]:[]),
    'Виртуальный вход по новому объявлению или уценке до лимита. Условный выход по цели после двух продаж других экземпляров не дешевле цели на той же площадке. Учтены заданные комиссии и расходы.',
    'В результате закрытых сделок нет переоценки открытых подарков. Учитывайте занятые средства и сроки ожидания.',
    'Это модель по наблюдениям Gift Satellite. Конкуренция и фактическое исполнение неизвестны. Реальные деньги не списываются.',
  ];
  // Telegram text length is measured in UTF-16. Drop examples first while
  // preserving the accounting summary and the interpretation warning.
  while(lines.join('\n').length>3000){
    let example=lines.findIndex(line=>line.startsWith('• Открыт')||line.startsWith('• Закрыт'));
    if(example<0)example=lines.findIndex(line=>line.startsWith('• Риск'));
    if(example<0)break;
    lines.splice(example,1);
  }
  return lines.join('\n');
}
