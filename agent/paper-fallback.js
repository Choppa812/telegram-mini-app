// This module feeds the paper portfolio only. A simulated venue outage
// never creates a signal, even inside the paper portfolio.
import {fallbackPick} from './fallback-pricing.js';
import {giftKey} from './value-policy.js';
import {marketName} from './opportunities.js';

export function paperSnapshots(rows,now){
 const result={};
 for(const r of rows){
  const s=r?.fallbackSnapshot;
  if(!s||!(s.observedAt<=now&&now-s.observedAt<=900000))continue;
  const key=giftKey(s);
  if(!result[key]||result[key].observedAt<s.observedAt)result[key]=s;
 }
 return result;
}

export function studyFallback(row,history,market,{now,marketNow,capital,fees,context,snapshot}){
 const options={now,marketNow,cap:capital,balance:capital,fees,context,snapshot,paperStudy:true};
 const pick=fallbackPick(row,history,market,options);
 if(!pick.value?.paperOnly)return {};
 const shadow={paperOnly:true,...row,price:pick.ceiling,exit:pick.value.exit,mode:pick.value.fallbackMode,
  estimatedFees:pick.value.estimatedFees};
 if(market.ok&&pick.snapshot){
  shadow.fallbackSnapshot=pick.snapshot;
  // Use only the fully observed case as a control. Remove a comparison
  // venue, keep the same buy venue and enforce the more conservative floor.
  const masked={...market,ok:false,rows:market.rows.map(book=>marketName(book.market)==='onchain'?
    {market:book.market,error:'NETWORK_OR_TIMEOUT'}:book)};
  const stress=fallbackPick(row,history,masked,{...options,venue:pick.value.market,snapshot:pick.snapshot});
  shadow.synthetic=true;
  shadow.stressPrice=stress.value?.coverage===3?stress.ceiling:null;
 }
 const quote=shadow.mode?{...row,ceiling:pick.ceiling,paperOnly:true,value:{...pick.value,tier:'reserve'}}:undefined;
 return {shadow,quote};
}

export function paperComparison(slices,now){
 const trials=slices.map(s=>s.shadow).filter(s=>s?.paperOnly);
 if(!trials.length)return null;
 const lower=trials.filter(s=>['lower','partial-lower'].includes(s.mode));
 const partial=trials.filter(s=>['partial','partial-lower'].includes(s.mode));
 const synthetic=trials.filter(s=>s.synthetic);
 return {paperOnly:true,estimated:trials.some(s=>s.estimatedFees),lower:lower.length,partial:partial.length,
  checked:synthetic.length,passed:synthetic.filter(s=>s.stressPrice>0).length,
  snapshots:paperSnapshots(trials,now),example:lower[0]??partial[0]};
}

export function comparisonText(study){
 if(!study?.paperOnly)return '';
 const s=study.example;
 return [
  `Только симуляция${study.estimated?' с оценочными комиссиями':''}. Сниженный выход — ${study.lower}, реальные срезы 3/4 — ${study.partial}.`,
  study.checked?`Стресс-тест без Onchain (искусственный отказ площадки) прошли ${study.passed} из ${study.checked}.`:null,
  s?`Пример Black · ${s.collection} / ${s.model}, покупка до ${s.price} TON, расчётная перепродажа ${s.exit} TON.`:null
 ].filter(Boolean).join('\n');
}
