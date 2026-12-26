import { BUY_FEE, BUY_MARKETS, marketName } from './opportunities.js';

const HOUR=3600000, DAY=24*HOUR;
const MIN_MARGIN=1.5;
const positive=value=>Number.isFinite(value)&&value>0;
const down=value=>Math.floor((value+1e-10)*100)/100;
// Gift Satellite history can use Telegram slugs (BDayCandle) instead of
// display names (B-Day Candle). Only normalize collection separators.
const collectionKey=name=>typeof name==='string'?name.normalize('NFKC').toLowerCase().replace(/[\s\p{Pd}'’]/gu,''):'';
const median=values=>{
  if(!values.length)return null;
  const sorted=[...values].sort((a,b)=>a-b);
  const middle=Math.floor(sorted.length/2);
  return sorted.length%2?sorted[middle]:(sorted[middle-1]+sorted[middle])/2;
};

// A transaction ID identifies a sale, not a particular collectible. An
// unidentified sale cannot establish that two different gifts traded.
export function giftSerial(row){
  if(typeof row?.slug==='string'&&row.slug.trim())return row.slug.trim().toLowerCase();
  for(const field of ['giftNumber','number','serial','num','serialNumber']){
    const raw=row?.[field];
    if((typeof raw==='string'||typeof raw==='number')&&/^\d+$/.test(raw)&&
      Number.isSafeInteger(Number(raw))&&Number(raw)>0)return 'serial:'+Number(raw);
  }
  return null;
}

function uniqueSales(sales,{collection,model,now,historyDays}){
  const latest=new Map(),events=new Set();
  const expected=collectionKey(collection);
  let unidentified=0;
  for(const row of sales){
    const time=Date.parse(row?.soldAt),price=Number(row?.normalizedPrice),market=marketName(row?.market);
    if(!positive(price)||!Number.isFinite(time)||time>now||time<now-historyDays*DAY||
       !Object.hasOwn(BUY_MARKETS,market)||row.currency&&!['ton','gram'].includes(String(row.currency).toLowerCase())||
       row.collectionName!=null&&collectionKey(row.collectionName)!==expected||row.modelName!=null&&row.modelName!==model||
       row.backdropName!=null&&row.backdropName!=='Black')continue;
    if(row._id&&events.has(row._id))continue;
    if(row._id)events.add(row._id);
    const serial=giftSerial(row);
    if(!serial){unidentified++;continue;}
    // The model and collection have already been fixed, so a sale reported
    // with an explicit number and another with a slug can be reconciled.
    const suffix=/(?:-|^serial:)(\d+)$/.exec(serial);
    const id=suffix?'serial:'+Number(suffix[1]):serial;
    if(!latest.has(id)||latest.get(id).time<time)latest.set(id,{market,time,price});
  }
  const rows=[...latest.values()].sort((a,b)=>a.time-b.time);
  // Filter extreme serial-number premiums and anomalously cheap transfers
  // within each period. Using today's anchor to censor the older periods
  // would hide a real market-wide fall of more than one third.
  const grouped=[[],[],[]];
  for(const s of rows)grouped[s.time>=now-7*DAY?2:s.time>=now-14*DAY?1:0].push(s);
  return {rows:grouped.flatMap(group=>{
    const anchor=median(group.map(s=>s.price));
    return group.filter(s=>s.price>=anchor*.5&&s.price<=anchor*1.5);
  }),unidentified};
}

export function costs(config={}){
  if(!config||typeof config!=='object'||Array.isArray(config)||config.blocked)return null;
  const {buyFee=BUY_FEE,sellFee=.02,transfer=0,delayHours=0}=config;
  if(![buyFee,sellFee,transfer,delayHours].every(v=>Number.isFinite(v)&&v>=0)||
     buyFee>=1||sellFee>=1||delayHours>=72)return null;
  return {buyFee,sellFee,transfer,delayHours,
    estimatedFees:['buyFee','sellFee','transfer','delayHours'].some(field=>config[field]===undefined)};
}

// Match each cheap observation to at most one unique *later* sale. Each
// demand event is consumed once. These observations are not simulated fills.
export function subsequentDemand(entries,exits,delayHours,hours){
  const matched=[];
  let next=0;
  for(const entry of entries){
    while(next<exits.length&&(exits[next].time<=entry.time||
      exits[next].time-entry.time<delayHours*HOUR))next++;
    if(next===exits.length)break;
    if(exits[next].time-entry.time<=hours*HOUR){
      matched.push(entry.time);
      next++;
    }
  }
  return matched;
}

function venuePrice(all,week,now,historyDays){
  const prices=week.map(s=>s.price).sort((a,b)=>a-b);
  const median7=median(prices);
  const daily=week.filter(s=>s.time>=now-DAY).map(s=>s.price);
  // With only two observations, require both to indicate a drop. A single
  // bargain should not reset the ordinary resale estimate for the day.
  const recent=daily.length>=3?median(daily):daily.length===2?Math.max(...daily):median7;
  const prior=all.filter(s=>s.time<now-7*DAY&&s.time>=now-14*DAY);
  const older=all.filter(s=>s.time<now-14*DAY);
  const median14=historyDays>=14&&prior.length>=3?median([...prices,...prior.map(s=>s.price)]):null;
  const median30=historyDays>=30&&older.length>=3?median(all.map(s=>s.price)):null;
  const anchors=[median7,median14,median30].filter(positive);
  const spread=Math.max(...anchors)/Math.min(...anchors)-1;
  const fair=Math.min(median7,recent);
  // Check sensitivity to dropping either extreme from the sample. Reject
  // large single-trade jumps and a sustained decline before proposing a bid.
  if(median(prices.slice(1))>median(prices.slice(0,-1))*1.1||
     fair<Math.max(...anchors)*.92)return null;
  return {fair,median7,median14,median30,spread,secondLowest:prices[1]};
}

function valueScore(offer){
  // Recurring fast demand and margin lead. A premium, scarce supply or
  // documented model rarity can break ties but never raise the bid itself.
  const {hits72,hits24,routeWeek,net,price,premium,competition,modelRarityPct,modelSupply,spread}=offer;
  const value=Math.min(.5,Math.max(-.5,premium??0));
  const rarity=modelRarityPct!=null?1/(1+modelRarityPct):modelSupply!=null?1/Math.log10(10+modelSupply):0;
  const liquidity=10*Math.log2(1+hits72)+5*Math.log2(1+hits24)+Math.min(routeWeek,14);
  // A low unreachable cap can imply a large hypothetical margin. Without
  // repeated entries, reward proximity to two observed sales instead.
  const economics=offer.entries>=2?40*Math.min(.25,net/price)+Math.min(net,5):
    12*Math.min(1,price/offer.secondLowest)-10;
  const scarcity=(competition==null?0:5/(1+competition))+2*rarity;
  const coverage=(offer.median14!=null?1:0)+(offer.median30!=null?1:0);
  return down(liquidity+economics+scarcity+value*8+coverage-10*Math.min(spread,1));
}

/**
 * Pure, read-only valuation for one exact Black model. All amounts are TON.
 * The caller supplies complete exact history for historyDays and medians
 * of other Black models in this collection. A watch item lacks repeatable
 * historical entries; it is deliberately separate from supported offers.
 */
export function evaluateValue({
  collection,model,backdrop,now,sales,market,historyDays=7,peerMedians=[],balance,cap=Infinity,fees={},
  modelSupply=null,modelRarityPct=null,paperStudy=false,
}){
  const offers=[],watch=[];
  const result={offers,watch,reason:null};
  if(!collection||!model||backdrop!=='Black')return {...result,reason:'INVALID_VARIANT'};
  if(!Number.isFinite(now)||!Array.isArray(sales)||!Number.isFinite(historyDays)||historyDays<7)
    return {...result,reason:'EXACT_SALES_UNAVAILABLE'};
  if(!positive(balance)||!(positive(cap)||cap===Infinity))return {...result,reason:'NO_BUDGET'};
  if(!Array.isArray(market?.rows)||market.ok===false||market.rows.some(row=>!row||row.error)||
     market.collection!=null&&collectionKey(market.collection)!==collectionKey(collection)||market.model!=null&&market.model!==model||
     market.backdrop!=null&&market.backdrop!==backdrop)return {...result,reason:'EXACT_MARKET_UNAVAILABLE'};
  const {rows,unidentified}=uniqueSales(sales,{collection,model,now,historyDays:Math.min(historyDays,30)});
  const week=rows.filter(s=>s.time>=now-7*DAY);
  const day=week.filter(s=>s.time>=now-DAY).length;
  Object.assign(result,{day,week:week.length,unidentified});
  const extended=day<2||week.length<8;
  // Only for the separate simulation. Keep the same venue/exit, cost and
  // stability checks, and require eight distinct serials in a full month.
  if(extended&&!(paperStudy===true&&historyDays===30&&rows.length>=8&&day>=1&&week.length>=4)){
    return {...result,reason:unidentified?'MISSING_SERIALS':'INSUFFICIENT_UNIQUE_SALES'};
  }
  const peers=Array.isArray(peerMedians)?peerMedians.filter(positive):[];
  const premium=peers.length>=2?median(week.map(s=>s.price))/median(peers)-1:null;
  const checked=new Set();
  for(const book of market.rows){
    const venue=marketName(book.market);
    if(!Object.hasOwn(BUY_MARKETS,venue)||checked.has(venue)||!positive(book.floor))continue;
    checked.add(venue);
    const cost=costs(fees?.[venue]??fees?.[book.market]);
    if(!cost)continue;
    const local=week.filter(s=>s.market===venue);
    if(local.length<3)continue;
    const stats=venuePrice(rows.filter(s=>s.market===venue),local,now,historyDays);
    if(!stats)continue;
    const exit=down(Math.min(stats.fair,book.floor-.01));
    const proceeds=exit*(1-cost.sellFee)-cost.transfer;
    const reserve=Math.max(BUY_FEE,cost.buyFee);
    const price=down(Math.min(cap,(balance-cost.transfer)/(1+reserve),book.floor-.5,
      (proceeds-MIN_MARGIN)/(1+cost.buyFee)));
    const net=proceeds-price*(1+cost.buyFee);
    if(!(price>0)||net+1e-9<MIN_MARGIN||price*(1+reserve)+cost.transfer>balance+1e-9)continue;
    const exits=local.filter(s=>s.price>=exit);
    if(exits.length<3||exits.at(-1).time-exits[0].time<18*HOUR||exits.at(-1).time<now-3*DAY)continue;
    const entries=local.filter(s=>s.price<=price);
    // A very small budget or an old low cap must not fill the watch list
    // with unattainable prices and apparently enormous resale margins.
    if(!entries.length&&price<stats.fair*.5)continue;
    const hits24=subsequentDemand(entries,exits,cost.delayHours,24).length;
    const matches=subsequentDemand(entries,exits,cost.delayHours,72);
    const competition=positive(book.distinctNearFloor)?book.distinctNearFloor:
      positive(book.count)?book.count:book.listings?.length||null;
    const offer={market:venue,price,exit,net,...cost,...stats,day,week:week.length,
      ...(extended?{paperOnly:true,month:rows.length}:{}),
      routeWeek:local.length,premium,competition,entries:entries.length,hits24,hits72:matches.length,
      modelRarityPct:positive(modelRarityPct)&&modelRarityPct<=100?modelRarityPct:null,
      modelSupply:Number.isSafeInteger(modelSupply)&&modelSupply>0?modelSupply:null};
    offer.score=valueScore(offer);
    if(matches.length>=2&&matches.at(-1)-matches[0]>=18*HOUR&&matches.at(-1)>=now-3*DAY)offers.push(offer);
    else watch.push(offer);
  }
  const compare=(a,b)=>b.score-a.score||b.net-a.net||a.market.localeCompare(b.market);
  offers.sort(compare);
  watch.sort(compare);
  if(!offers.length)result.reason=watch.length?'NO_REPEATED_FOLLOW_THROUGH':'NO_SUPPORTED_VENUE';
  return result;
}
