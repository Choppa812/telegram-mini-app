import { readSatellite } from './satellite.js';
import { readVariant } from './variants.js';
import { LISTING_MARKETS, readCrossMarket,deniedBook,isTransientBookError } from './cross.js';
import { subscriptionBody, writeSubscription } from './trading.js';
import { competitivePrice } from './competitive.js';
import {weeklyLimit,provenDemand} from './weekly-pricing.js';
import {marketQuote} from './market-quote.js';
import {BUY_MARKETS,marketName} from './opportunities.js';
import {valuePick,matchesVenue,supportsBidVenue,venueFlags,buySwitches,sameBuySwitches,knownBuySwitches} from './value-policy.js';
import {limitPick} from './limit-value.js';
import {fallbackPick} from './fallback-pricing.js';
import {isPartialFree,samePartialSlot,overlapsPartial,unfilteredPartial,partialSlotSnapshot} from './partial-plan.js';

export const BASE_PORTFOLIO = [
  {slot:1,original:'Xmas Stocking',collection:'Xmas Stocking',model:'Bloody',ceiling:19.89,minWeek:8},
  {slot:11,original:'Pool Float',collection:'Pool Float',model:'Sebastian',ceiling:20.09,minWeek:8},
  {slot:12,original:'Vice Cream',collection:'Vice Cream',model:'Bamboo Ice',ceiling:19.12,minWeek:8},
  {slot:14,original:'Lol Pop',collection:'Lol Pop',model:'Choco Pop',ceiling:22.12,minWeek:8},
  {slot:15,original:'Instant Ramen',collection:'Instant Ramen',model:'Sacred Grove',ceiling:19.17,minWeek:8},
  {slot:26,original:'Chill Flame',collection:'Chill Flame',model:'Lava Lamp',ceiling:20.39,minWeek:8},
  {slot:27,original:'B-Day Candle',collection:'Fresh Socks',model:'Brothers',ceiling:21.40,minWeek:8},
].map(row=>({...row,backdrop:'Black',pricing:'competitive'}));

// The user's slot assignments and trading limits are stored only in a private
// Vercel environment variable, never in the public repository.
export function loadPortfolio(raw=process.env.PRIVATE_PORTFOLIO_PLAN) {
  let rows;
  try { rows=JSON.parse(raw); } catch { throw new Error('PRIVATE_PORTFOLIO_PLAN_MISSING'); }
  if(!Array.isArray(rows)||rows.length!==21)throw new Error('INVALID_PRIVATE_PORTFOLIO_PLAN');
  const slots=new Set();
  for(const row of rows){
    if(!Number.isInteger(row.slot)||row.slot<1||row.slot>28||slots.has(row.slot)||
       !['original','collection','model'].every(key=>typeof row[key]==='string'&&row[key].length>1&&row[key].length<81)||
       !Number.isFinite(row.ceiling)||row.ceiling<=0||!Number.isInteger(row.minWeek)||row.minWeek<3||
       (row.backdrop!==undefined&&(typeof row.backdrop!=='string'||row.backdrop.length<2||row.backdrop.length>80))||
       (row.manualActivation!==undefined&&typeof row.manualActivation!=='boolean')||
       (row.pricing!==undefined&&row.pricing!=='competitive')||
       (row.previousModel!==undefined&&(typeof row.previousModel!=='string'||row.previousModel.length<2||row.previousModel.length>80)))
      throw new Error('INVALID_PRIVATE_PORTFOLIO_PLAN');
    slots.add(row.slot);
  }
  const overrides=process.env.PRIVATE_APPROVED_OVERRIDES;
  if(overrides){const extra=JSON.parse(overrides);if(!Array.isArray(extra)||extra.some(r=>r.slot!==7||r.original!=='Happy Brownie'||r.previousModel!=='Captain Flush'||r.collection!=='Trapped Heart'||r.model!=='Heartworm'||r.backdrop!=='Desert Sand'||r.ceiling!==15.5||r.minWeek!==8||r.manualActivation!==true||r.pricing!=='competitive'))throw new Error('INVALID_PRIVATE_PORTFOLIO_PLAN');for(const r of extra){const index=rows.findIndex(p=>p.slot===r.slot);if(index<0)throw new Error('INVALID_PRIVATE_PORTFOLIO_PLAN');rows[index]=r;}}
  return rows;
}

const roundDown = number => Math.floor((number + 1e-9) * 100) / 100;
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const partialNotes={
  PARTIAL_SKIPPED:'ставка не была применена, повторное включение пропущено',
  PARTIAL_INACTIVE:'ставка выключена, повторное включение пропущено',
  PARTIAL_SLOT_CHANGED:'настройки отличаются от подтверждённых, слот не тронут',
};

// An existing order can have credible resale demand even though its old
// ceiling has never been reached. This evidence may only reduce exposure.
function exitSupported(rule,value,now){
  if(!rule?.sales||!value||value.paperOnly||!(value.exit>0))return false;
  const exits=rule.sales.filter(s=>s.market===value.market&&s.price>=value.exit&&s.price<=value.exit*1.15);
  return exits.length>=2&&exits.at(-1).time-exits[0].time>=18*3600000&&now-exits.at(-1).time<=72*3600000;
}

function requireWeeklyHistory(history){
  if(![7,14,30].includes(history.historyDays)||!Array.isArray(history.valueSales)||
     ![history.day,history.week].every(s=>Number.isSafeInteger(s?.count)&&s.count>=0&&
       (!s.count||Number.isFinite(s.q1)&&s.q1>0))||
     history.day.count>history.week.count||history.week.count>history.valueSales.length)
    throw Error('EXACT_SALES_UNAVAILABLE');
}

// A partial approval authorizes filling an identified, inactive slot only.
// Later daily runs can adjust that position only while its last verified
// price, venue flags and exact filters still match the approved plan.
function partialGuard(plan,slots,activate,previous){
  if(plan.partial!==true)return null;
  const targets=slots.filter(s=>s?._id===plan.subscriptionId);
  const slot=targets[0];
  const skip=reason=>({slot:plan.slot,changed:false,reason});
  const changed=()=>{
    if(activate)throw Error(previous?'SLOT_CHANGED_DURING_ANALYSIS':'SLOT_CHANGED');
    return skip('PARTIAL_SLOT_CHANGED');
  };
  if(!plan.subscriptionId||targets.length!==1||previous&&!samePartialSlot(slot,previous))return changed();
  const others=slots.filter(s=>s?.portalsAutobuy===true&&s._id!==plan.subscriptionId&&s.collectionName===plan.collection);
  if(others.some(s=>overlapsPartial(s,plan)))return changed();
  if(activate){
    if(!isPartialFree(slot)||!plan.replaces||!samePartialSlot(slot,plan.replaces)||
       others.length>=3)return changed();
    return null;
  }
  if(slot.portalsAutobuy===false)return skip('PARTIAL_INACTIVE');
  if(slot.portalsAutobuy!==true||slot.portalsAutobuyQuantity!==1||
     slot.collectionName!==plan.collection||!same(slot.modelNames,[plan.model])||!same(slot.backdropNames,['Black'])||
     !unfilteredPartial(slot)||
     !Number.isFinite(plan.partialPrice)||plan.partialPrice<=0||Number(slot.portalsAutobuyMaxPrice)!==plan.partialPrice||
     !sameBuySwitches(slot,plan.partialFlags)||
     plan.venue&&!matchesVenue(slot,plan.venue))return changed();
  return null;
}

// The owner approved this one active order replacement. Keep every other
// active order protected, and refuse the replacement if its old state drifts.
function approvedSlotThreeReplacement(number, slot, plan) {
  return number===3 && plan.original==='Input Key' && plan.previousModel==='V For Vegan' &&
    plan.collection==='Vice Cream' && plan.model==='Sushi' && (plan.backdrop||'Black')==='Black' &&
    plan.ceiling<=19.08 && slot?.collectionName==='Input Key' &&
    same(slot.modelNames,['V For Vegan']) && same(slot.backdropNames,['Black']) &&
    slot.portalsAutobuy===true && slot.portalsAutobuyQuantity===1 &&
    Math.abs(Number(slot.portalsAutobuyMaxPrice)-37.28)<.001;
}

export async function applyPortfolioSlot(slotNumber, key, {
  beforeWrite, fetcher=fetch, pause=ms=>new Promise(resolve=>setTimeout(resolve,ms)),
  variantReader=readVariant, marketReader=readCrossMarket, portfolio=loadPortfolio(), allowManualActivation=false, allowApprovedReplacement=false,
}={}) {
  const plan=portfolio.find(item=>item.slot===slotNumber);
  if(!plan||!key||typeof beforeWrite!=='function')throw new Error('PORTFOLIO_CONFIGURATION_MISSING');
  const backdrop=plan.backdrop||'Black';
  if(backdrop!=='Black')throw new Error('BLACK_ONLY_PLAN_REQUIRED');
  const useValue=plan.pricing==='value';
  // Guard the stored venue against the actual subscription on BOTH reads.
  // Only a new all-market quote or an authorised daily migration can set
  // the target switches. Queue parameters never specify an execution venue.
  const allMarkets=plan.venue==='all4'||plan.expandMarkets===true;
  const bidVenue=allMarkets?'all4':plan.venue;
  const byMarket=(plan.automatic||plan.venue==='all4')&&plan.weekly&&plan.proofKind==='liquid'&&useValue;
  const limitMode=plan.limitMode===true;
  const fallback=limitMode&&plan.fallbackAllowed===true;
  if(limitMode&&(!useValue||plan.partial!==true||!plan.subscriptionId||plan.minDay!==0||plan.minWeek!==3||
    !Number.isFinite(plan.ceiling)||plan.ceiling<=0))throw Error('INVALID_VALUE_TARGET');
  if(plan.paperOnly||plan.value?.paperOnly)throw Error('PAPER_ONLY');
  if((useValue&&!supportsBidVenue(plan.venue))||(!useValue&&plan.venue))throw Error('INVALID_VALUE_TARGET');
  if(allMarkets&&(!byMarket||!limitMode||plan.reviewLegacy||
      plan.expandMarkets&&(!plan.automatic||!plan.refreshMarketCap)))throw Error('INVALID_VALUE_TARGET');
  if(plan.partialSkipped===true)return {slot:slotNumber,changed:false,reason:'PARTIAL_SKIPPED'};
  const activatePartial=plan.partial===true&&allowManualActivation===true&&allowApprovedReplacement===true&&!plan.preserveExisting;
  if(plan.refreshMarketCap&&(!byMarket||activatePartial||!plan.partial))throw Error('INVALID_VALUE_TARGET');
  const reviewLegacy=plan.reviewLegacy===true&&plan.weekly===true&&plan.partial===true&&!activatePartial;
  if(plan.reviewLegacy&&!reviewLegacy)throw Error('INVALID_VALUE_TARGET');
  if(activatePartial&&!useValue)throw Error('INVALID_VALUE_TARGET');
  if(plan.partial===true&&(allowManualActivation||allowApprovedReplacement)&&!activatePartial)
    return {slot:slotNumber,changed:false,reason:plan.preserveExisting?'PRESERVED_EXISTING':'AWAITING_MANUAL_ACTIVATION'};
  const [slotsResponse,profileResponse]=await Promise.all([
    readSatellite('/user/subscriptions',{},key,'token',fetcher),
    readSatellite('/user/me',{},key,'token',fetcher),
  ]);
  if(!slotsResponse.ok||!Array.isArray(slotsResponse.data)||!profileResponse.ok)throw new Error('ACCOUNT_READ_FAILED');
  if(profileResponse.data?.isAutobuyEnabled!==true)throw new Error('GLOBAL_AUTOBUY_DISABLED');
  const initialSkip=partialGuard(plan,slotsResponse.data,activatePartial);
  if(initialSkip)return initialSkip;
  const exactMatches=slotsResponse.data.filter(item=>item.collectionName===plan.collection&&same(item.modelNames,[plan.model])&&same(item.backdropNames,[backdrop]));
  if(plan.subscriptionId ? exactMatches.some(s=>s._id!==plan.subscriptionId&&s.portalsAutobuy===true) : exactMatches.length>1)
    throw new Error('SLOT_CHANGED');
  const slot=plan.subscriptionId?slotsResponse.data.find(s=>s._id===plan.subscriptionId):exactMatches[0]||slotsResponse.data[slotNumber-1];
  const planned=slot?.collectionName===plan.collection&&same(slot.modelNames,[plan.model])&&same(slot.backdropNames,[backdrop]);
  const previous=slot?.collectionName===plan.original&&(!plan.previousModel||same(slot.modelNames,[plan.previousModel]));
  if(!slot||!planned&&!previous)throw new Error('SLOT_CHANGED');
  if(plan.manualActivation&&!planned&&!allowManualActivation)return {slot:slotNumber,changed:false,reason:'AWAITING_MANUAL_ACTIVATION'};
  const replacementAllowed=current=>approvedSlotThreeReplacement(slotNumber,current,plan)||
    (allowApprovedReplacement&&plan.subscriptionId===current?._id&&plan.replaces&&
     Object.keys(plan.replaces).every(k=>same(plan.replaces[k],current[k])));
  const approvedReplacement=plan.partial!==true&&replacementAllowed(slot);
  if(slot.portalsAutobuy===true&&slot.collectionName!==plan.collection&&!approvedReplacement)throw new Error('SLOT_ALREADY_ACTIVE');
  if(slot.portalsAutobuy===true&&!same(slot.modelNames,[plan.model])&&!approvedReplacement)throw new Error('ACTIVE_MODELS_CHANGED');
  if(slot.portalsAutobuyQuantity>1)throw new Error('SLOT_QUANTITY_CHANGED');
  const now=Date.now();
  let history;
  try{
    history=await variantReader(plan.collection,plan.model,backdrop,key,{fetcher,pause,maxPages:useValue||reviewLegacy?36:100,
      excludeRetiredMarkets:true,...(useValue||reviewLegacy?{valueHistory:true,now}:{})});
  }catch(error){
    if(['TimeoutError','AbortError'].includes(error?.name)||error?.message==='fetch failed')throw Error('TEMPORARY_MARKET_UNAVAILABLE');
    throw error;
  }
  if([401,403].includes(history?.status))throw Error('MARKET_ACCESS_DENIED');
  if(isTransientBookError('HTTP_'+history?.status))throw Error('TEMPORARY_MARKET_UNAVAILABLE');
  if(!history?.ok||!history.complete)throw new Error('EXACT_SALES_UNAVAILABLE');
  if(plan.trimExcess||reviewLegacy||allMarkets)requireWeeklyHistory(history);
  let weak=history.week.count<plan.minWeek||history.day.count<(limitMode?0:plan.minDay||2)||!Number.isFinite(history.week.q1)||
     (plan.pricing==='competitive'&&!Number.isFinite(history.day.q1));
  const excess=plan.trimExcess&&plan.partial&&!activatePartial&&slotsResponse.data.filter(s=>s.portalsAutobuy&&s.collectionName===plan.collection).length>3;
  if(excess)weak=true;
  let market,valued,detail;
  const pricingInfo={};
  let reviewCap=Infinity;
  if((useValue||reviewLegacy)&&!weak){
    if(reviewLegacy&&profileResponse.data.tonBalance==null)throw Error('INVALID_BALANCE');
    const balance=Number(profileResponse.data.tonBalance);
    if(!Number.isFinite(balance)||balance<0)throw Error('INVALID_BALANCE');
    if(!balance)return {slot:slotNumber,changed:false,reason:'BALANCE_INSUFFICIENT_FOR_SINGLE_PURCHASE'};
    market=await marketReader(plan.collection,key,fetcher,pause,backdrop,plan.model,{captureListings:true,...(fallback||plan.weekly?{retryMissing:true,parallelBooks:true}:{})});
    if(deniedBook(market))throw Error('MARKET_ACCESS_DENIED');
    const rule=plan.weekly?weeklyLimit(plan,history,market,Date.now(),allMarkets):null;
    if(rule?.error&&rule.error!=='INSUFFICIENT_UNIQUE_SALES')throw Error(rule.error);
    if(reviewLegacy&&rule?.error)throw Error('EXACT_SALES_UNAVAILABLE');
    const cap=Math.min(plan.ceiling,rule?.cap??Infinity);
    if(reviewLegacy&&!useValue){
      // Old broad subscriptions have one shared price. Do not select a new
      // venue or infer that the best observed exit applies on all of them.
      const venues=Object.keys(BUY_MARKETS).filter(v=>plan.partialFlags[BUY_MARKETS[v]]);
      if(!venues.length)throw Error('EXACT_MARKET_UNAVAILABLE');
      const picks=venues.map(venue=>valuePick(plan,history,market,{balance,now,cap,venue,allowWatch:true}));
      if(picks.some(p=>!exitSupported(rule,p.value,now)))throw Error('EXACT_MARKET_UNAVAILABLE');
      reviewCap=Math.min(plan.partialPrice,cap,...picks.map(p=>p.ceiling));
      pricingInfo.expectedExit=Math.min(...picks.map(p=>p.value.exit));
      pricingInfo.discount=rule.discount;
    }else{
      if(!allMarkets&&(reviewLegacy||byMarket&&!activatePartial)&&!market.rows.some(b=>marketName(b.market)===plan.venue&&b.floor>0))
        throw Error('EXACT_MARKET_UNAVAILABLE');
      const pick=fallback?fallbackPick:limitMode?limitPick:valuePick;
      valued=byMarket?marketQuote(allMarkets?{...plan,venue:bidVenue}:plan,history,market,{balance,now,marketNow:Date.now(),allMarkets,
        ...(allMarkets?{}:{venue:bidVenue}),
        executionCap:plan.refreshMarketCap?(plan.ownerCeiling??Infinity):plan.ceiling})
        :pick(plan,history,market,{balance,now,marketNow:Date.now(),cap,venue:plan.venue,
        allowWatch:plan.allowWatch===true||reviewLegacy,explain:reason=>{detail=reason;}});
      if(rule?.error)valued={reason:rule.error};
      if(reviewLegacy&&!valued.value&&['DEPTH','LOW_CAP'].includes(detail))
        throw Error('EXACT_MARKET_UNAVAILABLE');
      if(byMarket&&valued.value&&!valued.weekly?.confirmed)throw Error('EXACT_SALES_UNAVAILABLE');
      if(allMarkets&&valued.value&&(valued.value.allIn!==true||valued.value.market!=='all4'||valued.weekly.proof?.market!=='all4'||valued.value.coverage!==4))
        throw Error('EXACT_MARKET_UNAVAILABLE');
      if(!byMarket&&valued.value&&(plan.automatic||reviewLegacy)&&
         (!provenDemand(rule,valued.value,valued.ceiling,now)||valued.value.watch&&!plan.allowWatch)){
        if(reviewLegacy&&exitSupported(rule,valued.value,now)){
          reviewCap=Math.min(plan.partialPrice,cap,valued.ceiling);
          pricingInfo.net=valued.value.net+(valued.ceiling-reviewCap)*(1+valued.value.buyFee);
        }else valued={reason:'NO_REPEATED_FOLLOW_THROUGH'};
      }
      if(rule&&valued.value)Object.assign(pricingInfo,{expectedExit:valued.value.exit,discount:rule.discount,net:pricingInfo.net??valued.value.net});
      if(valued.snapshot&&valued.value?.coverage===4)pricingInfo.fallbackSnapshot=valued.snapshot;
      if(valued.value?.fallbackMode)pricingInfo.fallbackMode=valued.value.fallbackMode;
      if(valued.value?.missingMarket)pricingInfo.missingMarket=valued.value.missingMarket;
      if(['TEMPORARY_MARKET_UNAVAILABLE','MARKET_ACCESS_DENIED'].includes(valued.reason))throw Error(valued.reason);
      if(!valued.value&&market?.rows?.some(r=>isTransientBookError(r?.error)))throw Error('TEMPORARY_MARKET_UNAVAILABLE');
      if(!valued.value&&(detail==='UNKNOWN_ROUTE_COSTS'||valued.reason==='UNKNOWN_ROUTE_COSTS'))throw Error('EXACT_MARKET_UNAVAILABLE');
      if(!valued.value&&!['INSUFFICIENT_UNIQUE_SALES','NO_VERIFIED_VENUE','NO_SUPPORTED_VENUE','NO_REPEATED_FOLLOW_THROUGH'].includes(valued.reason)){
        throw Error(valued.reason==='EXACT_MARKET_UNAVAILABLE'?valued.reason:'EXACT_SALES_UNAVAILABLE');
      }
    }
  }
  if(weak||useValue&&!valued.value){
    const diagnostic=fallback?{detail:weak?'INSUFFICIENT_EXACT_SALES':detail??valued?.reason}:{};
    if(useValue&&!planned)return {slot:slotNumber,changed:false,reason:'NO_VERIFIED_VENUE',...diagnostic};
    if(slot.portalsAutobuy!==true)return {slot:slotNumber,changed:false,reason:'INSUFFICIENT_EXACT_SALES',...diagnostic};
    const [latest,account]=await Promise.all([readSatellite('/user/subscriptions',{},key,'token',fetcher),
      useValue||plan.partial?readSatellite('/user/me',{},key,'token',fetcher):null]);
    if((useValue||plan.partial)&&(!account.ok||!Number.isFinite(Number(account.data?.tonBalance))||account.data?.isAutobuyEnabled!==true))throw Error('ACCOUNT_REREAD_FAILED');
    const current=latest.ok&&Array.isArray(latest.data)?latest.data.find(item=>item._id===slot._id):null;
    if(plan.partial===true){
      if(!latest.ok||!Array.isArray(latest.data))throw Error('ACCOUNT_REREAD_FAILED');
      const skip=partialGuard(plan,latest.data,activatePartial,slot);
      if(skip)return skip;
    }
    if(!current||current._id!==slot._id||current.portalsAutobuy!==true||current.collectionName!==slot.collectionName||!same(current.modelNames,slot.modelNames)||!same(current.backdropNames,slot.backdropNames)||current.portalsAutobuyQuantity!==slot.portalsAutobuyQuantity||Number(current.portalsAutobuyMaxPrice)!==Number(slot.portalsAutobuyMaxPrice))throw new Error('SLOT_CHANGED_DURING_ANALYSIS');
    if(excess&&latest.data.filter(s=>s.portalsAutobuy&&s.collectionName===plan.collection).length<=3)
      return {slot:slotNumber,changed:false,reason:'ALREADY_SET'};
    const body=subscriptionBody(current,{models:current.modelNames||[]},current.portalsAutobuyMaxPrice);
    Object.assign(body,{backdropNames:current.backdropNames||[],portalsAutobuy:false,portalsAutobuyQuantity:0,autobuyTg:false,autobuyPortals:false,autobuyTonnel:false,autobuyMrkt:false,
      ...(current.autobuyOnchain!==undefined||plan.venue==='all4'?{autobuyOnchain:false}:{})});
    await beforeWrite();
    await writeSubscription(slot._id,body,key,fetcher);
    await pause(600);
    const verify=await readSatellite('/user/subscriptions',{},key,'token',fetcher);
    const saved=verify.ok&&Array.isArray(verify.data)?verify.data.find(item=>item._id===slot._id):null;
    if(!saved||saved.portalsAutobuy!==false||saved.portalsAutobuyQuantity!==0||
       plan.partial===true&&(saved.collectionName!==plan.collection||!same(saved.modelNames,[plan.model])||
        !same(saved.backdropNames,['Black'])||!sameBuySwitches(saved,body)))throw new Error('DISABLE_NOT_VERIFIED');
    return {slot:slotNumber,changed:true,collection:plan.collection,model:plan.model,disabled:true,reason:excess?'COLLECTION_LIMIT':'INSUFFICIENT_EXACT_SALES',
      ...(plan.partial?{disabledSnapshot:partialSlotSnapshot(saved)}:{})};
  }
  market??=await marketReader(plan.collection,key,fetcher,pause,backdrop,plan.model);
  const validatedPartial=fallback&&valued?.value?.coverage===3&&valued.value.market===plan.venue;
  if((!market?.ok&&!validatedPartial)||market.model!==plan.model||market.backdrop!==backdrop||!Array.isArray(market.rows)||market.rows.length!==LISTING_MARKETS.length)
    throw new Error('EXACT_MARKET_UNAVAILABLE');
  const floors=market.rows.map(row=>Number(row.floor)).filter(value=>Number.isFinite(value)&&value>0);
  if(!floors.length)throw new Error('EXACT_MARKET_EMPTY');
  const floor=useValue&&!allMarkets?market.rows.find(r=>marketName(r.market)===bidVenue)?.floor:Math.min(...floors);
  const price=Math.min(reviewCap,useValue?valued.ceiling:plan.pricing==='competitive'
    ? competitivePrice({ceiling:plan.ceiling,day:history.day.q1,week:history.week.q1,floor})
    : roundDown(Math.min(plan.ceiling,(history.week.q1*.92-3)/1.03,floor-2)));
  if(!Number.isFinite(price)||price<=0)throw new Error('INVALID_PRICE');
  const [latestSlots,latestProfile]=await Promise.all([
    readSatellite('/user/subscriptions',{},key,'token',fetcher),
    readSatellite('/user/me',{},key,'token',fetcher),
  ]);
  if(!latestSlots.ok||!Array.isArray(latestSlots.data)||!latestProfile.ok)throw new Error('ACCOUNT_REREAD_FAILED');
  if(latestProfile.data?.isAutobuyEnabled!==true)throw new Error('GLOBAL_AUTOBUY_DISABLED');
  const latestSkip=partialGuard(plan,latestSlots.data,activatePartial,slot);
  if(latestSkip)return latestSkip;
  const current=latestSlots.data.find(item=>item._id===slot._id),balance=Number(latestProfile.data?.tonBalance);
  if(!current||current._id!==slot._id||current.collectionName!==slot.collectionName||current.portalsAutobuy!==slot.portalsAutobuy||
     !same(current.modelNames,slot.modelNames)||!same(current.backdropNames,slot.backdropNames)||
     current.portalsAutobuyQuantity!==slot.portalsAutobuyQuantity||
     Math.abs(Number(current.portalsAutobuyMaxPrice)-Number(slot.portalsAutobuyMaxPrice))>.001||
     (approvedReplacement&&!replacementAllowed(current)))throw new Error('SLOT_CHANGED_DURING_ANALYSIS');
  if(!Number.isFinite(balance))throw new Error('INVALID_BALANCE');
  // Gift Satellite's current limit is the delivered total. The quote
  // already reserves fees and delivery when estimating the lot price.
  const debit=allMarkets?price:price*(1+Math.max(.03,valued?.value.buyFee??0))+(valued?.value.transfer??0);
  if(balance<debit)return {slot:slotNumber,changed:false,reason:'BALANCE_INSUFFICIENT_FOR_SINGLE_PURCHASE'};
  const body=subscriptionBody(current,{models:[plan.model]},price);
  if(plan.partial!==true||activatePartial)body.subscriptionName=`${plan.collection} / ${plan.model} / ${backdrop}`;
  Object.assign(body,{collectionName:plan.collection,
    modelNames:[plan.model],backdropNames:[backdrop],symbolNames:[],portalsAutobuy:true,portalsAutobuyQuantity:1,
    autobuyTg:true,autobuyPortals:true,autobuyTonnel:false,autobuyMrkt:true});
  if(useValue)Object.assign(body,venueFlags(bidVenue));
  else if(plan.partial===true&&!activatePartial)for(const k of buySwitches)body[k]=plan.partialFlags[k];
  if(!knownBuySwitches(current))throw Error('SLOT_CHANGED_DURING_ANALYSIS');
  if(current.portalsAutobuy===true&&current.collectionName===plan.collection&&
     (!useValue||matchesVenue(current,bidVenue)&&current.portalsAutobuyQuantity===1)&&
     Math.abs(Number(current.portalsAutobuyMaxPrice)-price)<.001&&same(current.modelNames,[plan.model])&&same(current.backdropNames,[backdrop]))
    return {slot:slotNumber,changed:false,reason:'ALREADY_SET',price,...pricingInfo};
  if(validatedPartial){
    const checkAt=Date.now();
    if(checkAt-valued.snapshot.observedAt>900000||market.rows.some(r=>!r.error&&checkAt-r.observedAt>120000))
      throw Error('TEMPORARY_MARKET_UNAVAILABLE');
  }
  if(plan.weekly&&(!pricingInfo.expectedExit||market.rows.some(r=>Date.now()-r.observedAt>120000)))
    throw Error('TEMPORARY_MARKET_UNAVAILABLE');
  await beforeWrite({price,slots:latestSlots.data,...(byMarket?{expectedExit:pricingInfo.expectedExit}:{}),
    ...(allMarkets?{venue:bidVenue}:{})});
  await writeSubscription(current._id,body,key,fetcher);
  // Retry only the GET of an unchanged old snapshot. A different live
  // order, unexpected venue or uncertain write must never trigger a PUT.
  for(const ms of [600,1200,2400]){
    await pause(ms);
    const verify=await readSatellite('/user/subscriptions',{},key,'token',fetcher);
    const found=verify.ok&&Array.isArray(verify.data)?verify.data.filter(item=>item._id===current._id):[];
    const saved=found.length===1?found[0]:null;
    if(saved&&saved.portalsAutobuy===true&&saved.portalsAutobuyQuantity===1&&
       saved.collectionName===plan.collection&&same(saved.modelNames,[plan.model])&&same(saved.backdropNames,[backdrop])&&
       (!useValue||matchesVenue(saved,bidVenue))&&Number(saved.portalsAutobuyMaxPrice)===price&&
       (!plan.partial||sameBuySwitches(saved,body)&&unfilteredPartial(saved)))break;
    if(!saved||ms===2400||!samePartialSlot(saved,current))throw new Error('PORTFOLIO_WRITE_NOT_VERIFIED');
  }
  return {slot:slotNumber,changed:true,collection:plan.collection,model:plan.model,backdrop,price,floor,...pricingInfo,
    ...(allMarkets?{venue:bidVenue}:{}),
    daySales:valued?.value.day??history.day.count,weekSales:valued?.value.week??history.week.count,balance};
}

export const isMissingMarketData = error => ['EXACT_MARKET_UNAVAILABLE','EXACT_MARKET_EMPTY','EXACT_SALES_UNAVAILABLE','TEMPORARY_MARKET_UNAVAILABLE'].includes(error?.message);

export async function applyPortfolio(key, options={}) {
  const result={checked:0,changed:0,skipped:0,details:[]};
  const portfolio=(options.portfolio||loadPortfolio()).filter(row=>(row.backdrop||'Black')==='Black');
  const selected=options.batch===undefined?portfolio:portfolio.slice(options.batch*3,options.batch*3+3);
  if(!selected.length)throw new Error('INVALID_PORTFOLIO_BATCH');
  const deferred=[];
  for(const plan of selected){
    let row;
    try {
      row=await applyPortfolioSlot(plan.slot,key,{...options,portfolio});
    } catch(error) {
      if(!options.continueOnMarketError||!isMissingMarketData(error))throw error;
      deferred.push(plan.slot);
      row={slot:plan.slot,changed:false,reason:error.message};
    }
    result.checked++;
    if(row.changed)result.changed++;else result.skipped++;
    if(selected.length===1&&row.fallbackSnapshot)result.fallbackSnapshot=row.fallbackSnapshot;
    if(plan.partial===true&&selected.length===1&&row.changed){
      if(row.disabled){
        result.disabled=true;
        if(row.disabledSnapshot)result.disabledSnapshot=row.disabledSnapshot;
      }
      else {
        result.lastPrice=row.price;
        if(row.venue==='all4')result.lastVenue='all4';
      }
    }
    result.details.push(row.changed
      ? row.disabled ? `#${row.slot} ${row.collection} / ${row.model} · выключен — ${row.reason==='COLLECTION_LIMIT'?'лимит коллекции':'недостаточно спроса'}`
      : `#${row.slot} ${row.collection} / ${row.model} / ${row.backdrop}: ${row.price.toFixed(2)} TON; ${row.daySales}/${row.weekSales} продаж${row.missingMarket?' · 3/4 без '+row.missingMarket:''}${row.fallbackMode?.includes('lower')?' · снижена цена выхода':''}`
      : `#${row.slot} ${plan.collection} / ${plan.model}: ${partialNotes[row.reason]??row.reason}`);
    if (options.onProgress) await options.onProgress({ ...result, details:[...result.details] });
  }
  if(deferred.length)result.details.push(`Без изменений из-за неполных рыночных данных: слоты ${deferred.join(', ')}.`);
  return result;
}

export async function applyBasePortfolio(key, options={}) {
  return applyPortfolio(key,{...options,portfolio:BASE_PORTFOLIO});
}

export async function applyFullPortfolio(key, options={}) {
  const privateRows=loadPortfolio();
  const portfolio=[...BASE_PORTFOLIO,...privateRows].sort((a,b)=>a.slot-b.slot);
  if(portfolio.length!==28||new Set(portfolio.map(row=>row.slot)).size!==28)
    throw new Error('INVALID_PRIVATE_PORTFOLIO_PLAN');
  return applyPortfolio(key,{...options,portfolio});
}

export async function applyPrestige(key, options={}) {
  const portfolio=options.portfolio||loadPortfolio();
  const targets=[
    {slot:2,collection:'Swiss Watch',model:'Gameboy',backdrop:'Moonstone'},
    {slot:6,collection:'Nail Bracelet',model:'Rusty Nail',backdrop:'Jade Green'},
  ];
  if(targets.some(target=>!portfolio.some(row=>row.slot===target.slot&&row.collection===target.collection&&
    row.model===target.model&&row.backdrop===target.backdrop&&row.manualActivation===true)))
    throw new Error('PRESTIGE_PLAN_NOT_PUBLISHED');
  const result={checked:0,changed:0,skipped:0,details:[]};
  for(const target of targets){
    const row=await applyPortfolioSlot(target.slot,key,{...options,portfolio,allowManualActivation:true});
    result.checked++;
    if(row.changed)result.changed++;else result.skipped++;
    result.details.push(row.changed
      ? `#${row.slot} ${row.collection} / ${row.model} / ${row.backdrop}: ${row.price.toFixed(2)} TON; ${row.daySales}/${row.weekSales} продаж`
      : `#${target.slot} ${target.collection}: ${row.reason}`);
  }
  return result;
}

