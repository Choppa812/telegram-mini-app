import { readSatellite } from './satellite.js';
import { inspectBackground } from './research-insights.js';
import { readPositions } from './planning.js';
import { assignResearchSlots } from './research-apply.js';
import { blockedNotice } from './apply-status.js';
import {venueLabel} from './value-policy.js';
import { checkedPartial, confirmationKeyboard, confirmationText, mayConfirm, partialError, researchOptions, sameResearchSlots, slotTarget, summarizePartial } from './research-confirmation.js';
import {isPartialResearch} from './partial-plan.js';
import {verifiedWhileBlocked} from './daily-slots.js';
import { evidenceLabel, researchText, researchDetails } from './portfolio-research.js';

const money = value => value != null && Number.isFinite(Number(value))
 ? `${Number(value).toFixed(2)} TON` : '—';
const dateText = value => new Intl.DateTimeFormat('ru-RU',{
 dateStyle:'short',timeStyle:'short',timeZone:'Europe/Moscow',
}).format(new Date(value))+' МСК';

function progressText(run){
 if(!run)return 'Black · анализ ещё не запускался';
 if(run.finishedAt){
  const p=run.partialPreview;
  const summary=p?.error?'план не прошёл сверку':
   Array.isArray(p?.additions)?`кандидатов ${p.additions.length} · запасных ${p.reserves?.length??0}`:
   run.selected?.length?'расчёт завершён':'нет новых вариантов';
  const missing=run.coverage?.filter(c=>!c.complete&&!c.excludedBlack)??[];
  return `Black · ${dateText(run.finishedAt)} · ${summary}`+
   (missing.length?'\nНеполная история · '+missing.slice(0,3).map(c=>c.collection).join(', '):'');
 }
 if(run.status==='discovering')return `Black · коллекции ${run.coverage?.length??0}/${run.discoveryTotal??'…'}`;
 if(run.status==='running')return `Black · сочетания ${run.index}/${run.candidates.length}`;
 return 'Black · анализ не завершён';
}
function lessonText(run){
 if(run?.studyError)return 'Обучение · данные недоступны';
 if(!run?.lesson)return null;
 const {tracked,checked,used,closed}=run.lesson;
 return `Прогнозы · на проверке ${tracked} · проверено ${checked} · учтено в подборе ${used} · реальных продаж ${closed}`;
}

export async function dashboard({store,key,reader=readPositions}) {
 const [positions,paused,report,lastSuccess,run,plan,auto] = await Promise.all([
  reader(key).catch(()=>null),store.isPaused(),store.getReport(),store.getLastSuccessfulReport(),
  store.getResearchRun(),store.getActiveResearchPlan(),store.isAutopilotEnabled?.(),
 ]);
 if(!paused)await inspectBackground(store,run);
 const successful = report?.status==='completed' ? report : lastSuccess;
 const mode=auto===true?'Авто по расписанию · /manual для согласования':'Новые ставки по согласованию';
 const live=positions?.ok&&Array.isArray(positions.rows);
 const global=positions?.autobuyEnabled;
 return [
  `${paused?'Настройка на паузе':'Настройка включена'} · ${mode}`,
  live?`Баланс ${money(positions.balance)} · слоты ${positions.rows.filter(row=>row.active).length}/${positions.rows.length} · автобай ${global===true?'включён':global===false?'выключен':'не проверен'}`:'Баланс и слоты сейчас недоступны.',
  live&&store.allMarkets?`Все три площадки · ${positions.rows.filter(row=>row.active&&row.threeOn&&row.quantity===1).length}/${positions.rows.length} слотов`:null,
  live&&store.allMarkets&&positions.rows.some(row=>row.active&&row.threeOn&&!row.allMarkets)?
   'Дополнительные настройки · №'+positions.rows.flatMap((row,i)=>row.active&&row.threeOn&&!row.allMarkets?[i+1]:[]).join(', ')+' · /positions':null,
  successful?.date ? `Успешный пересчёт · ${dateText(successful.date)}` : 'Успешного пересчёта пока нет',
  progressText(run),lessonText(run),
  report?.status==='error' ? `Сбой пересчёта · ${report.reason||'причина неизвестна'}${report.retryPending?' · повтор запланирован':''}` : null,
  ['blocked','disconnected'].includes(report?.status)?`Пересчёт недоступен · ${report.reason||'проверьте подключение'}`:null,
  report?.status==='in_progress' ? `Пересчёт идёт · проверено ${report.checked}` : null,
  plan?.status==='applying'?'Ставки проверяются · /applystatus':null,
  plan?.reservePolicy?.hold?`Нужна сверка слота №${plan.reservePolicy.hold.slot} · /applystatus`:null,
  !paused&&plan?.status==='blocked'&&plan.partial?`На пересчёте только проверенные ставки · ${verifiedWhileBlocked(plan).length}`:null,
  plan?.status==='blocked' ? blockedNotice(plan) : null,
 ].filter(Boolean).join('\n');
}

// Only retry reads. An uncertain Telegram send or subscription update must
// never be retried by this view. A saved report alone cannot authorize a bid.
async function loadViewState(store){
 const read=()=>Promise.all([store.getResearchRun(),store.getActiveResearchPlan?.(),store.isPaused?.()]);
 try{return await read();}
 catch{
  await new Promise(resolve=>setTimeout(resolve,300));
  return read();
 }
}
async function planInventory(reader,key){
 // readSatellite already retries transport failures and transient HTTP codes.
 try{
  const result=await reader('/user/subscriptions',{},key,'token');
  if(result?.ok&&Array.isArray(result.data))return result.data;
 }catch{}
 return null;
}
export async function planView({store,key,page,reader=readSatellite,now=Date.now()}) {
 const [run,active,paused] = await loadViewState(store);
 if(run?.automatic){
  const samePlan=active?.id&&active.id===run.id;
  const notice=samePlan&&active.status==='blocked'?blockedNotice(active):
   !paused&&samePlan&&active.status==='applying'?'Проверяю ставки.':null;
  return {text:[paused?'Настройка на паузе.':null,notice,
   page!==undefined?researchDetails(run,page):!run.finishedAt?progressText(run):
    [dateText(run.finishedAt),confirmationText(run,now),lessonText(run)].filter(Boolean).join('\n'),
  ].filter(Boolean).join('\n'),options:paused?{}:researchOptions(run,now)};
 }
 if(active?.id&&active.id===run?.id){
  const notice=active.status==='blocked'?blockedNotice(active):active.status==='applying'?
   'Этот план уже применяется. Проверить ход выполнения можно в /applystatus.':
   'Этот план уже обработан. Проверить фактические ставки можно в /applystatus.';
  return {text:[notice,active.status==='blocked'?'Нажмите «Запустить анализ», чтобы собрать новую подборку.':null,
   page===undefined?researchText(run,{offerConfirmation:false}):researchDetails(run,page)].filter(Boolean).join('\n'),options:{}};
 }
 if(paused)return {text:['Автонастройка на паузе. Подтверждение отключено.',
  page===undefined?researchText(run,{offerConfirmation:false}):researchDetails(run,page)].join('\n'),options:{}};
 if(isPartialResearch(run)){
  const body=page===undefined?researchText(run,{offerConfirmation:false}):researchDetails(run,page);
  if(!run.partialPreview||run.partialPreview.error)return {text:[body,confirmationText(run,now)].join('\n'),options:{}};
  const current=await planInventory(reader,key);
  if(!current)return {text:body+'\nЭто сохранённый результат. Не удалось сверить слоты с Gift Satellite. Подтверждение недоступно. Повторите «Посмотреть план».',options:{}};
  try{
   const summary=summarizePartial(checkedPartial(run,current,active,now));
   if(JSON.stringify(summary)!==JSON.stringify(run.partialPreview))throw Error('PARTIAL_SLOTS_CHANGED');
   if(run.limitSearch&&page===undefined)return {text:researchText(run),options:researchOptions(run,now)};
   return {text:[body,confirmationText(run,now)].join('\n'),options:researchOptions(run,now)};
  }catch(error){return {text:partialError(error),options:{}};}
 }
 const canConfirm = run?.scope==='Black' && mayConfirm(run,now);
 const options = canConfirm ? {reply_markup:confirmationKeyboard(run)} : {};
 if(page!==undefined&&!canConfirm)return {text:researchDetails(run,page),options:{}};
 if(!canConfirm) return {text:researchText(run,{offerConfirmation:false})+(run?.status==='completed'?'\nПодбор устарел. Запустите анализ заново.':''),options};
 const current=await planInventory(reader,key);
 if(!current) {
  const saved=page===undefined?researchText(run,{offerConfirmation:false}):researchDetails(run,page);
  return {text:saved+'\nЭто сохранённый результат. Не удалось сверить слоты с Gift Satellite. Подтверждение недоступно. Повторите «Посмотреть план».',options:{}};
 }
 if(!sameResearchSlots(run,current))return {text:'Состав слотов изменился. Нажмите «Запустить анализ», чтобы подобрать подарки на все текущие слоты.',options:{}};
 if(page!==undefined)return {text:researchDetails(run,page),options};
 const rows = assignResearchSlots(run.selected,current);
 const selectedByGift = new Map(run.selected.map(row=>[JSON.stringify([row.collection,row.model,row.backdrop]),row]));
 const lines = rows.map(row=>{
  const slot = current[row.slot-1];
  const before = slot.collectionName ? `${slot.collectionName} / ${slot.modelNames?.join(', ')||'любая модель'} / ${slot.backdropNames?.join(', ')||'любой фон'}` : 'пустой слот';
  const after = `${row.collection} / ${row.model} / ${row.backdrop}${row.venue?' · '+venueLabel(row.venue)+(row.allowWatch?' · резерв':''):''}`;
  const previous = slot.portalsAutobuy ? money(slot.portalsAutobuyMaxPrice) : 'выкл.';
  const evidence = selectedByGift.get(JSON.stringify([row.collection,row.model,row.backdrop]))?.evidence;
  return `${row.slot}. ${before===after?after:`${before} → ${after}`}. ${previous} → потолок ${money(row.ceiling)}${evidence?` · ${evidenceLabel(evidence.tier)}`:''}.`;
 });
 const date = dateText(run.finishedAt);
 return {text:[`План Black на ${rows.length} слотов. Анализ завершён ${date}.`,...lines,confirmationText(run,now)].join('\n'),options};
}
