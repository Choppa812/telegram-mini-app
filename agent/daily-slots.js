import {applyPortfolio, BASE_PORTFOLIO, loadPortfolio} from './portfolio.js';
import {dailyReport} from './control.js';
import {createHash} from 'node:crypto';
import {deferOrder,scheduleReserve} from './reserve-apply.js';
import {buySwitches,matchesVenue,knownBuySwitches,venueFlags,fourSwitchesOn} from './value-policy.js';
import {readSatellite} from './satellite.js';
import {matchesPlan} from './apply-status.js';

const dayOf = date => new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit'}).format(date);

// Validate the last verified venue before requesting any change of markets.
function dailyPolicy(row,auto){
  if(row.partial!==true||row.partialSkipped||row.backdrop!=='Black'||!row.subscriptionId||
     !row.collection||!row.model||!Number.isFinite(row.partialPrice)||!Number.isFinite(row.ceiling)||
     !(row.partialPrice>0)||!(row.partialPrice<=row.ceiling)||
     !knownBuySwitches(row.partialFlags)||!buySwitches.every(flag=>typeof row.partialFlags[flag]==='boolean')||
     !buySwitches.some(flag=>row.partialFlags[flag])||
     (row.pricing==='value'?!matchesVenue(row.partialFlags,row.venue):!!row.venue||row.automatic))return null;
  return {...row,weekly:true,automatic:true,trimExcess:auto,reviewLegacy:!row.automatic&&row.venue!=='all4'};
}

// An unfinished addition must never be treated as an approved live row.
// The daily guard will independently check ID, last price and filters.
export function verifiedWhileBlocked(plan){
  if(plan?.status!=='blocked'||!plan.partial||!Array.isArray(plan.rows))return [];
  return plan.rows.filter(r=>r.partial===true&&r.slot!==plan.failedSlot&&!r.partialSkipped&&r.backdrop==='Black'&&
    r.subscriptionId&&r.partialFlags&&Number.isFinite(r.partialPrice)&&r.partialPrice>0&&r.partialPrice<=r.ceiling&&
    (r.preserveExisting===true||plan.results?.some(v=>v.slot===r.slot&&v.changed===true&&!v.disabled)));
}

export async function checkDailySlots({message,store,send,enqueue,key,notifyOnError=false,now=new Date(),apply=applyPortfolio,reader=readSatellite}) {
  const day=dayOf(now);
  if(message && message.day!==day)return {status:'expired'};
  if(await store.isPaused())return {status:'paused'};
  const lease=await store.acquireBidLease();
  if(!lease)throw Error('BID_UPDATE_IN_PROGRESS');
  let next;
  try {
    const result=await dailyReport({store,send,now,notifyOnError,cumulative:true,run:key?async({beforeWrite,onProgress})=>{
      const plan=await store.getActiveResearchPlan();
      const blocked=plan?.status==='blocked';
      if(plan&&!blocked&&plan.status!=='completed')throw Error('INITIAL_APPLY_RUNNING');
      const rows=blocked?verifiedWhileBlocked(plan):(plan?.rows ?? [...BASE_PORTFOLIO,...(await store.isPortfolioEnabled()?loadPortfolio():[])]).filter(row=>(row.backdrop||'Black')==='Black');
      if(blocked&&!rows.length)return {status:'blocked',checked:0,changed:0,skipped:0,details:['Нет подтверждённых ставок для пересчёта. /applystatus — сверка слотов.']};
      if(!rows.length)throw Error('INVALID_PRIVATE_PORTFOLIO_PLAN');
      const inventory=createHash('sha256').update(JSON.stringify([plan?.id,rows.map(r=>[r.slot,r.subscriptionId,r.collection,r.model])])).digest('hex');
      let state=await store.getDailySlots(day);
      if(!state || state.inventory!==inventory){
        state={inventory,index:0,checked:0,changed:0,skipped:0,details:[]};
        await store.saveDailySlots(day,state);
      }
      onProgress(state);
      // Stop an interrupted rollout before the next PUT. A provider might
      // accept the price but ignore a new switch. Resolve the saved intent
      // by reading the actual subscription; a mismatch stays on hold.
      const pending=rows.find(r=>r.pendingVenue==='all4');
      if(pending){
        const result=await reader('/user/subscriptions',{},key,'token');
        const data=result?.ok&&Array.isArray(result.data)?result.data.filter(s=>s._id===pending.subscriptionId):[];
        const live=data.length===1?data[0]:null;
        if(!live||!Number.isFinite(pending.pendingMarketPrice)||
           !matchesPlan(live,{...pending,partialPrice:pending.pendingMarketPrice,venue:'all4',partialFlags:venueFlags('all4')})){
          return {...state,status:'blocked',details:[`Не подтверждены все четыре площадки в слоте №${pending.slot}. Повторная запись остановлена. /positions`]};
        }
        Object.assign(pending,{partialPrice:pending.pendingMarketPrice,ceiling:pending.pendingMarketPrice,
          expectedExit:pending.pendingExit,venue:'all4',allIn:true,partialFlags:venueFlags('all4'),
          proofKind:'liquid',weekly:true,limitMode:true,allowWatch:true,minDay:0,minWeek:3});
        for(const k of ['pendingVenue','pendingMarketPrice','pendingExit','fallbackAllowed','fallbackSnapshot'])delete pending[k];
        await store.saveActiveResearchPlan(plan);
        if(state.pendingWrite&&rows[state.index]===pending){
          state.pendingWrite=false;
          state.checked++;state.changed++;state.index++;
          await store.saveDailySlots(day,state);
        }
      }
      if(state.index<rows.length && message?.inventory===inventory && message.index===state.index){
        const row=rows[state.index];
        const auto=!!await store.isAutopilotEnabled?.();
        // Make room only by retiring orders still under our control. Rows
        // with manual edits, unverified fills or missing IDs are never touched.
        const policy=auto||row.partial&&store.isAutopilotEnabled?dailyPolicy(row,auto):row;
        if(auto&&store.marketBased&&policy?.pricing==='value'&&policy.venue){
          Object.assign(policy,{proofKind:'liquid',reviewLegacy:false,refreshMarketCap:true,
            limitMode:true,minDay:0,minWeek:3,allowWatch:true});
          if(store.allMarkets&&policy.venue!=='all4')policy.expandMarkets=true;
        }
        const uncertain=Boolean(state.pendingWrite||row.pendingMarketPrice!=null);
        let step;
        if(uncertain)step={checked:1,changed:0,skipped:1,details:[`#${row.slot} — предыдущая запись не подтверждена. Проверьте /positions.`]};
        else if(!policy)step={checked:1,changed:0,skipped:1,details:[`#${row.slot} — нет подтверждённой активной ставки, без изменений.`]};
        else {
          const deadline=AbortSignal.timeout(140000);
          const fetcher=(url,options={})=>fetch(url,{...options,signal:options.signal?AbortSignal.any([options.signal,deadline]):deadline});
          try {
            step=await apply(key,{portfolio:[policy],fetcher,continueOnMarketError:true,beforeWrite:async({price,expectedExit,venue}={})=>{
              deadline.throwIfAborted();
              if(auto&&!await store.isAutopilotEnabled())throw Error('AUTOMATION_PAUSED');
              await beforeWrite();
              if(policy.refreshMarketCap&&price!==undefined){
                if(!Number.isFinite(price)||price<=0||!Number.isFinite(expectedExit)||expectedExit<=price||
                   price>(row.ownerCeiling??Infinity))throw Error('INVALID_PRICE');
                // Publish before PUT. Keep the last confirmed price as the
                // identity guard until the provider verifies the new one.
                row.ceiling=Math.max(row.partialPrice,price);
                row.pendingMarketPrice=price;
                row.pendingExit=expectedExit;
                if(policy.expandMarkets||row.venue==='all4'){
                  if(venue!=='all4')throw Error('INVALID_VALUE_TARGET');
                  row.pendingVenue='all4';
                }
                await store.saveActiveResearchPlan(plan);
              }
              state.pendingWrite=true;
              await store.saveDailySlots(day,state);
              await beforeWrite();
              if(auto&&!await store.isAutopilotEnabled())throw Error('AUTOMATION_PAUSED');
            }});
          } catch(error) {
            if(!deadline.aborted||state.pendingWrite)throw error;
            step={checked:1,changed:0,skipped:1,details:[`#${row.slot} — площадка не ответила вовремя.`]};
          }
        }
        // The bid lease still protects the published plan. Advance the price
        // guard only after the provider has confirmed a write by re-reading.
        if(plan?.partial&&row.partial&&(step.changed||step.fallbackSnapshot)){
          if(step.disabled){
            row.partialSkipped=true;
            if(step.disabledSnapshot)row.vacant=step.disabledSnapshot;
            if(step.disabledSnapshot&&auto===!!plan.automatic&&(!store.allMarkets||plan.allMarkets)&&
               deferOrder(plan,row,'INSUFFICIENT_EXACT_SALES',Date.now(),step.disabledSnapshot))
              step.details.push(`№${row.slot} — после пересчёта проверю утверждённые запасные варианты.`);
          }else if(Number.isFinite(step.lastPrice)&&step.lastPrice>0){
            row.partialPrice=step.lastPrice;
            if(policy.refreshMarketCap&&row.pendingMarketPrice===step.lastPrice){
              if(row.pendingVenue==='all4'){
                if(step.lastVenue!=='all4')throw Error('PORTFOLIO_WRITE_NOT_VERIFIED');
                Object.assign(row,{venue:'all4',allIn:true,partialFlags:venueFlags('all4'),proofKind:'liquid',
                  weekly:true,limitMode:true,allowWatch:true,minDay:0,minWeek:3});
                delete row.pendingVenue;
                delete row.fallbackAllowed;
                delete row.fallbackSnapshot;
              }
              row.ceiling=step.lastPrice;
              row.expectedExit=row.pendingExit;
              delete row.pendingMarketPrice;
              delete row.pendingExit;
            }
          }
          if(step.fallbackSnapshot)row.fallbackSnapshot=step.fallbackSnapshot;
          await store.saveActiveResearchPlan(plan);
        }
        state={...state,index:state.index+1,pendingWrite:false,checked:state.checked+step.checked,
          changed:state.changed+step.changed,skipped:state.skipped+step.skipped,
          details:[...state.details,...step.details],uncertain:[...(state.uncertain||[]),...(uncertain?[row.slot]:[])]};
        await store.saveDailySlots(day,state);
        onProgress(state);
      }
      if(state.index===rows.length){
        if(plan?.reservePolicy&&!await store.isPaused()&&(!plan.automatic||await store.isAutopilotEnabled()))
          await scheduleReserve(plan,enqueue);
        const details=state.details.slice(-9);
        if(store.allMarkets&&await store.isAutopilotEnabled?.()&&!await store.isPaused()){
          // Re-read the whole account, including orders outside our plan.
          // Only count verified single-item subscriptions on the four buy venues.
          try{
            const result=await reader('/user/subscriptions',{},key,'token');
            if(!result?.ok||!Array.isArray(result.data))throw Error('ACCOUNT_READ_FAILED');
            const live=result.data.filter(s=>s.portalsAutobuy===true);
            const joint=live.filter(s=>s.portalsAutobuyQuantity===1&&Number(s.portalsAutobuyMaxPrice)>0&&fourSwitchesOn(s));
            const summary={active:live.length,all:joint.length,total:result.data.length,extra:joint.filter(s=>!matchesVenue(s,'all4')).length};
            console.info('Black venue verification '+JSON.stringify(summary));
            details.push(`По API включено ${summary.active}/${summary.total} · на всех четырёх площадках ${summary.all}`);
          }catch{details.push('Сбой итоговой сверки площадок. Проверьте /positions.');}
        }
        if(blocked)details.push('Проверены только ранее подтверждённые слоты. Остальные не изменялись. /applystatus — сверка.');
        if(state.uncertain?.length)details.push('Проверьте неподтверждённые записи в /positions: '+state.uncertain.join(', '));
        return {...state,details};
      }
      next={kind:'daily-slots',day,inventory,index:state.index,notifyOnError};
      return {status:'in_progress',checked:state.checked,changed:state.changed,skipped:state.skipped,details:state.details.slice(-10)};
    }:undefined});
    if(result.duplicate && !await store.getDayReport(day))throw Error('DAILY_CHECK_BUSY');
    return result;
  } finally {
    await store.releaseBidLease(lease);
    if(next)await enqueue('catalog-scan',next,{idempotencyKey:`daily:${day}:${next.inventory}:${next.index}:${Number(notifyOnError)}`,retentionSeconds:86400});
  }
}
