// A diagnostic for a single skipped addition. No write, no new plan,
// no queue messages and no substitutions of the approved market or price.
import {readVariant} from './variants.js';
import {readCrossMarket} from './cross.js';
import {readSatellite} from './satellite.js';
import {limitPick,limitSales} from './limit-value.js';
import {fallbackPick} from './fallback-pricing.js';
import {valuePick,venueLabel,supportsBidVenue} from './value-policy.js';
import {samePartialSlot,isPartialFree} from './partial-plan.js';
import {freeForAutomatic} from './automatic.js';
import {weeklyLimit,evidenceSummary} from './weekly-pricing.js';
import {marketQuote} from './market-quote.js';

const reasons={
 TEMPORARY_MARKET_UNAVAILABLE:'Не хватает свежих цен площадок для резервного расчёта. Нужна повторная проверка.',
 MARKET_ACCESS_DENIED:'Площадка отклонила авторизацию. Нужна проверка доступа.',
 UNKNOWN_ROUTE_COSTS:'Нет подтверждённых расходов и сроков перевода для резервного расчёта.',
 RECENT_SALES:'На выбранной площадке нужно хотя бы две продажи разных экземпляров за неделю и одну за последние 72 часа.',
 PRICE_DROP:'Свежие цены слишком низки относительно истории продаж.',
 EXIT_DEMAND:'Для расчётной цены перепродажи нужны две сопоставимые продажи с интервалом от 18 часов, последняя за 72 часа.',
 NET_MARGIN:'Не хватает запаса после комиссий или доступного баланса.',
 LOW_CAP:'Расчётная ставка слишком далека от цен сделок.',
 DEPTH:'Недостаточно разных предложений вблизи минимальной цены выбранной площадки.',
 INSUFFICIENT_UNIQUE_SALES:'Недостаточно сопоставимых продаж разных экземпляров.',
 NO_REPEATED_FOLLOW_THROUGH:'Не подтвердился повторный спрос после дешёвых сделок.',
 NO_VERIFIED_VENUE:'На одобренной площадке не подтверждены все условия покупки и перепродажи.',
};
export async function reviewSkipped(slot,{store,key,reader=readSatellite,historyReader=readVariant,marketReader=readCrossMarket,now=Date.now()}){
 const plan=await store.getActiveResearchPlan();
 const row=plan?.rows?.find(r=>r.slot===slot);
 const weekly=row?.weekly||await store.isAutopilotEnabled?.();
 const byMarket=row?.venue==='all4'||store.marketBased&&await store.isAutopilotEnabled?.();
 const allMarkets=row?.venue==='all4'||!!(byMarket&&store.allMarkets);
 if(plan?.status!=='completed'||!plan.partial||!row?.partialSkipped||row.pricing!=='value'||
   !supportsBidVenue(row.venue)||row.backdrop!=='Black'||(!weekly&&(row.preserveExisting||!plan.additions?.includes(row.subscriptionId))))
  return 'Для проверки укажите пропущенный слот завершённого частичного плана. /applystatus — список.';
 const [profile,subs]=await Promise.all([reader('/user/me',{},key,'token'),reader('/user/subscriptions',{},key,'token')]);
 const balance=Number(profile?.data?.tonBalance);
 if(!subs?.ok||!Array.isArray(subs.data)||!profile?.ok||!Number.isFinite(balance))throw Error('ACCOUNT_READ_FAILED');
 const matches=subs.data.filter(s=>s._id===row.subscriptionId);
 if(matches.length!==1||!isPartialFree(matches[0])||
    (weekly?!freeForAutomatic(matches,plan).includes(row.subscriptionId):!samePartialSlot(matches[0],row.replaces)))
  return 'Настройки слота изменились. Сверьте /applystatus.';
 const {collection,model,backdrop,venue,ceiling:cap}=row;
 const history=await historyReader(collection,model,backdrop,key,{maxPages:36,excludeRetiredMarkets:true,valueHistory:true,now});
 if(!history?.ok||!history.complete)throw Error('EXACT_SALES_UNAVAILABLE');
 const lines=[`№${slot} · ${collection} / ${model} / Black · ${venueLabel(allMarkets?'all4':venue)} · прежний лимит ${cap.toFixed(2)} TON.`,
  `Продажи за 24 часа и неделю — ${history.day.count} и ${history.week.count}.`];
 if(byMarket&&history.week.count<3){
  lines.push('Нужно минимум три разных проданных экземпляра за неделю.');
 }else if(!byMarket&&(history.week.count<row.minWeek||history.day.count<(row.limitMode?0:row.minDay||2)||!Number.isFinite(history.week.q1))){
  lines.push(`По условиям нужны продажи за сутки и неделю — минимум ${row.limitMode?0:row.minDay||2} и ${row.minWeek}.`);
 }else{
  const fallback=row.limitMode&&row.fallbackAllowed===true;
  const market=await marketReader(collection,key,undefined,undefined,backdrop,model,{captureListings:true,...(fallback||weekly?{retryMissing:true,parallelBooks:true}:{})});
  const rule=weekly?weeklyLimit(row,history,market,Date.now(),allMarkets):null;
  if(rule?.error)return [...lines,'Не хватает свежих рыночных данных. Проверка без записи.'].join('\n');
  let detail;
  const pick=byMarket?marketQuote(allMarkets?{...row,venue:'all4'}:row,history,market,{balance,now,allMarkets,...(allMarkets?{}:{venue})}):
   (fallback?fallbackPick:row.limitMode?limitPick:valuePick)(row,history,market,{balance,now,marketNow:Date.now(),cap:Math.min(cap,rule?.cap??Infinity),venue,
    allowWatch:row.allowWatch===true,explain:reason=>{detail=reason;}});
  if(allMarkets){
   lines.push(`По четырём рынкам · ${rule.sales.length} разных продаж за неделю · ${rule.askCount} предложений, медиана ${rule.askMedian.toFixed(2)} TON.`);
  }else if(row.limitMode){
   const local=limitSales(row,history.valueSales,now).filter(s=>s.market===venue);
   lines.push(`Разных проданных экземпляров на ${venueLabel(venue)} за неделю — ${local.length}, за 72 часа — ${local.filter(s=>s.time>=now-72*3600000).length}.`);
  }
  if(pick.value?.missingMarket)lines.push(`Свежие предложения 3/4, нет ответа от ${pick.value.missingMarket}. Применён увеличенный запас.`);
  if(pick.value?.fallbackMode?.includes('lower'))lines.push(`Более низкая подтверждённая цена перепродажи — ${pick.value.exit.toFixed(2)} TON.`);
  if(byMarket&&pick.value)lines.push(`Медиана ${rule.median.toFixed(2)} TON · перепродажа ~${pick.value.exit.toFixed(2)} · расчётный запас ${(100*pick.value.roi).toFixed(1)}%`);
  const proof=!byMarket&&rule&&evidenceSummary(rule,pick,now);
  const full=subs.data.filter(s=>s.portalsAutobuy&&s.collectionName===collection).length>=3;
  lines.push(full?'Уже включены три модели коллекции.':proof&&!proof.confirmed?
   (proof.reason==='noEntry'?'Нет сопоставимых сделок в пределах лимита.':'Не подтверждён спрос после покупки по лимиту.'):
   pick.value?`По текущим рыночным данным подходит цена до ${pick.ceiling.toFixed(2)} TON.`:
   reasons[detail??pick.reason]??'Данных для расчёта недостаточно.');
 }
 return [...lines,'Повторная проверка без изменения ставок.'].join('\n');
}

export async function handleSlotReview(update,context){
 const m=update?.message,owner=context.ownerId;
 if(!owner||!Number.isSafeInteger(update.update_id)||m?.chat?.type!=='private'||String(m.chat.id)!==String(owner)||
    String(m.from?.id)!==String(owner))return false;
 const match=/^\/checkslot ([1-9]\d{0,3})$/.exec(m.text?.trim?.()??'');
 if(!match)return false;
 const report=await reviewSkipped(Number(match[1]),context).catch(()=>'Не удалось проверить слот. Ставки не менялись.');
 await context.send(report);
 return true;
}
