import {createHash} from 'node:crypto';
import {menuKeyboard} from './bot-menu.js';
import {isPartialResearch,partialPlan,partialSlotKey,partialErrors} from './partial-plan.js';
import {venueLabel,VALUE_VERSION} from './value-policy.js';

export const slotTarget = run => run?.slotTarget ?? 28;
export const researchPageCount = run => Math.ceil(((run?.selected?.length||0)+(run?.reserves?.length||0))/7);
export const approvalDeadline=run=>Math.min(run.finishedAt,...[...run.selected,...(run.reserves??[])].map(r=>r.checkedAt))+86400000;
export const hasReserveScope=run=>run?.reserveTarget===10&&run.limitSearch===true&&
 Array.isArray(run.reserves)&&run.reserves.length>0&&run.partialPreview?.reserves?.length===run.reserves.length&&
 run.partialPreview.active>run.partialPreview.unmanaged;

// Keep the initial approval tied to both the published rules (including
// owner-lowered caps) and the account configuration seen by this analysis.
export function previousKey(plan){
 return createHash('sha256').update(JSON.stringify([plan?.id,plan?.status,plan?.rows])).digest('hex');
}
export function freshResearch(run,now=Date.now()){
 const recent=n=>Number.isFinite(n)&&n<=now&&now-n<=86400000;
 return recent(run?.finishedAt)&&(run.valuationVersion!==VALUE_VERSION||
   [...run.selected,...(run.reserves??[])].every(row=>row.value&&!row.value.paperOnly&&!row.paperOnly&&recent(row.checkedAt)));
}
export function partialError(error){
 return Object.hasOwn(partialErrors,error?.message)?partialErrors[error.message]:
  'Не удалось безопасно сверить частичный план. Слоты не менялись. Запустите анализ заново.';
}
export function checkedPartial(run,slots,active,now=Date.now()){
 if(!freshResearch(run,now))throw Error('PARTIAL_RESEARCH_EXPIRED');
 if(run.previousKey!==previousKey(active))throw Error('PARTIAL_SLOTS_CHANGED');
 return partialPlan(run,slots,active,now);
}
export function summarizePartial(result){
 const {additions,matched,retained,unmanaged,skipped,free}=result;
 return {additions:additions.map(({slot,subscriptionId,collection,model,venue,ceiling,allowWatch,limitMode})=>
  ({slot,subscriptionId,collection,model,venue,ceiling,allowWatch,...(limitMode?{limitMode:true}:{})})),matched,skipped,free,
  ...(result.reserves?{reserves:result.reserves.map(({collection,model,venue,ceiling,allowWatch,limitMode})=>
    ({collection,model,venue,ceiling,allowWatch,...(limitMode?{limitMode:true}:{})}))}:{}),
  active:retained.length+unmanaged.length,unmanaged:unmanaged.length};
}
export function attachPartialPreview(run,active){
 delete run.partialPreview;
 if(!isPartialResearch(run))return;
 try{run.partialPreview=summarizePartial(checkedPartial(run,run.slots,active));}
 catch(error){run.partialPreview={error:partialError(error)};}
}
export function mayConfirm(run,now=Date.now()){
 if(!run||!freshResearch(run,now))return false;
 if(isPartialResearch(run))return !!run.partialPreview?.additions?.length||hasReserveScope(run);
 return !run.limitSearch&&run.status==='completed'&&run.selected?.length===slotTarget(run)&&!run.selected.some(r=>r.value?.mode==='limit');
}
export function researchOptions(run,now=Date.now()){
 if(mayConfirm(run,now))return {reply_markup:confirmationKeyboard(run)};
 if(isPartialResearch(run))return {reply_markup:menuKeyboard(null,researchPageCount(run))};
 return {};
}

function inventoryText(run,now){
 const p=run.partialPreview,addition=new Map(p.additions.map(r=>[r.slot,r]));
 const number=n=>Number.isFinite(n)?n.toFixed(2).replace('.',','):'—';
 const line=r=>`${r.collection} / ${r.model} · ${venueLabel(r.venue)} · до ${number(r.ceiling)} TON${r.limitMode?' · реже':''}${r.allowWatch?' · быстрый спрос не подтверждён':''}`;
 const lines=[`Основные позиции Black · ${p.active+p.additions.length}/${slotTarget(run)}. Запасные · ${p.reserves.length}/10.`,
  `Новых ставок — ${p.additions.length}. Действующих без изменений — ${p.active}. Количество для каждой новой ставки — 1.`];
 if(p.additions.length)lines.push(`Если все пройдут проверку, будут работать ${p.active+p.additions.length} из ${slotTarget(run)} слотов.`);
 if(p.matched.length)lines.push(`Уже работают на подходящих условиях — №${p.matched.join(', ')}.`);
 if(p.unmanaged)lines.push(`Вне автоматического управления — ${p.unmanaged}.`);
 if(p.reserves.length<10)lines.push('В запас включены только варианты, прошедшие проверку.');
 for(const [i,s] of run.slots.entries()){
  const row=addition.get(i+1);
  const current=s.portalsAutobuy===true?`${s.collectionName} / ${s.modelNames?.join(', ')||'любая модель'} · ${number(Number(s.portalsAutobuyMaxPrice))} TON · без изменений`:'нет подходящего назначения';
  lines.push(`№${i+1} · ${row?'новая · '+line(row):current}`);
 }
 if(p.reserves.length)lines.push('Запасные по приоритету · Black',...p.reserves.map((r,i)=>`З${i+1} · ${line(r)}`));
 if(!mayConfirm(run,now))return [...lines,'Нет новых назначений для подтверждения.'].join('\n');
 lines.push('«Реже» означает меньше данных о спросе. Срок продажи может быть дольше.',
  'Одно подтверждение разрешает реальные покупки по новым ставкам и перечисленным заменам. Запасные не занимают дополнительные слоты.',
  'Если основная ставка не проходит проверку, бот проверит запасные по порядку. Лимит замены не выше обоих потолков. При сбое до записи бот повторит проверку через 5, 20 и 60 минут.',
  'В течение срока плана замена также возможна после подтверждённого отключения самим контроллером из-за слабого спроса. Ручные отключения и исполненные заявки не заменяются.',
  'Снижение цены выхода по сделкам и расчёт по трём площадкам при сбое четвёртой требуют точных расходов. При оценочных расходах эти два режима доступны только в симуляции.',
  `Замены разрешены до ${new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'}).format(approvalDeadline(run))} МСК. Перед записью проверю рынок, паузу, слот и баланс с комиссией.`,
  `/confirmplan ${researchToken(run)}`);
 return lines.join('\n');
}
function partialText(run,now){
 const p=run.partialPreview;
 if(!freshResearch(run,now))return 'Расчёты устарели. Нажмите «Запустить анализ». Слоты не менялись.';
 if(!p||p.error)return p?.error||'Для частичного подтверждения нужен свежий расчёт. Нажмите «Запустить анализ».';
 if(run.reserveTarget===10&&p.reserves)return inventoryText(run,now);
 const reasons={ACTIVE_CONFLICT:'уже есть активная ставка с другими условиями',COLLECTION_LIMIT:'достигнут лимит Chill Flame',NO_FREE_SLOT:'нет свободного слота'};
 const lines=[
  `Частичный план Black. Новых ставок — ${p.additions.length}. Действующих без изменений — ${p.active}. ${p.additions.length?'Останется свободных мест':'Свободных мест'} — ${p.free}.`,
  run.limitSearch&&p.additions.length?`Если все пройдут повторную проверку, будут работать ${p.active+p.additions.length} из ${slotTarget(run)} слотов.`:null,
  p.additions.some(r=>r.limitMode)?'Пометка «реже» означает меньше данных о спросе. Срок продажи может быть дольше. Расчёты доступны в «Основаниях».':null,
  p.matched.length?`Уже работают на подходящих условиях — №${p.matched.join(', ')}. Повторно их не выставляю.`:null,
  p.unmanaged?`Вне автоматического управления останется ${p.unmanaged} действующих ставок.`:null,
  ...p.skipped.map(r=>`Пропуск ${r.collection} / ${r.model} — ${reasons[r.reason]||'нет безопасного места'}.`),
  ...p.additions.map(r=>`№${r.slot} · ${r.collection} / ${r.model} · ${venueLabel(r.venue)} · до ${r.ceiling.toFixed(2)} TON × 1${r.limitMode?' · реже':''}${r.allowWatch?' · резерв':''}`),
 ];
 if(p.additions.length)lines.push(
  p.additions.some(r=>r.allowWatch)?'Включён резерв. Повторяемость выгодной перепродажи не подтверждена.':null,
  '«Подтвердить этот план» разрешает реальные покупки только по перечисленным новым ставкам. Перед записью проверю продажи, предложения и баланс с комиссией. Остальные слоты не меняю.',
  `/confirmplan ${researchToken(run)}`);
 else lines.push('Изменений для подтверждения нет. Действующие ставки сохранены.');
 return lines.filter(Boolean).join('\n');
}

export function sameResearchSlots(run, slots) {
 if(run?.slotTarget===undefined)return slots.length===slotTarget(run);
 const expected = new Set(run.slots.map(slot=>slot._id));
 return slots.length===slotTarget(run)&&expected.size===slots.length&&
  new Set(slots.map(slot=>slot._id)).size===slots.length&&slots.every(slot=>expected.has(slot._id));
}

export function researchToken(run){
 return createHash('sha256').update(JSON.stringify({id:run.id,scope:run.scope,
  ...(run.reserveTarget===10?{policy:'black-reserves-v1',reserveTarget:10,expires:approvalDeadline(run),
   terms:[...run.selected,...run.reserves].map(r=>[r.collection,r.model,r.backdrop,r.ceiling,r.checkedAt,
     r.value?.market,r.value?.mode,r.value?.watch,r.value?.buyFee,r.value?.sellFee,r.value?.transfer,r.value?.delayHours,
     r.fallbackAllowed===true,r.fallbackSnapshot])}:{}),
  ...(run.limitSearch?{limitSearch:true,modes:run.selected.map(r=>r.value?.mode??'strict')}:{}),
  caps:run.collectionCaps,selected:run.selected.map(r=>[r.collection,r.model,r.backdrop,r.ceiling,
   ...(r.value?[r.value.market,r.value.watch,r.value.buyFee,r.value.sellFee,r.value.transfer,r.value.delayHours]:[])]),
  ...(run.slotTarget!==undefined?{slots:run.slots.map(slot=>slot._id).sort()}:{}),
  ...(isPartialResearch(run)?{partial:run.partialPreview,previous:run.previousKey,state:partialSlotKey(run.slots)}:{}),
 })).digest('hex').slice(0,16);
}
export function confirmationText(run,now=Date.now()){
 if(isPartialResearch(run))return partialText(run,now);
 if(run?.limitSearch&&run.status==='completed')return 'Не удалось сверить новые ставки со свободными слотами. Запустите анализ заново.';
 if(run?.status==='insufficient')return run.selected?.length?'Для этой подборки запустите свежий анализ.':'Анализ завершён. Подходящих ставок нет. Действующие слоты не менялись.';
 if(!run||run.status!=='completed'||run.selected?.length!==slotTarget(run))return 'Подбор ещё не готов: /researchstatus — состояние.';
 if(!freshResearch(run,now))return 'Подбор устарел. Дождитесь нового ежедневного анализа. Слоты не менялись.';
 const reserves=run.selected.filter(row=>row.value?.watch||row.evidence?.tier===0).length;
 if(run.selected.some(r=>r.value))return [
  `Проверить расчёты можно кнопками «Основания». С повторным спросом ${run.selected.length-reserves}, в резерве ${reserves}.`,
  reserves?'Подтверждение включает и резерв. В нём есть спрос на модель, но мало повторных примеров выгодной покупки с последующей продажей.':null,
  'Кнопка «Подтвердить этот план» разрешает реальные покупки только на указанных площадках до указанных потолков. Перед записью проверю продажи, предложения и баланс.',
  `/confirmplan ${researchToken(run)}`,
 ].filter(Boolean).join('\n');
 const legacyNote=run.fullCatalog?'Этот план рассчитан по прежним правилам. В нём нет ограничения покупки одной площадкой. Для нового расчёта нажмите «Запустить анализ» или дождитесь вечернего подбора.\n':'';
 const reserveNote=reserves===run.selected.length&&reserves>0?
  `Все позиции в резерве (${reserves} из ${reserves}). За неделю ни у одной модели не подтвердились и покупка по ставке, и подходящие продажи на той же площадке. Подтверждение разрешит автопокупку и для этих позиций.\n`:
  reserves?`В плане резервных позиций ${reserves}. Для них не подтверждена покупка и перепродажа на одной площадке по расчётной ставке.\n`:'';
 return `${legacyNote}Проверить основания: /researchdetails 0–${researchPageCount(run)-1}.\n${reserveNote}Подтвердить этот план и выставить автобай:\n/confirmplan ${researchToken(run)}\nПеред применением рынок и баланс проверяются заново. Цены могут быть ниже указанных потолков; слабые сочетания не включаются.`;
}
export function confirmationKeyboard(run){
 return menuKeyboard(researchToken(run),researchPageCount(run));
}
