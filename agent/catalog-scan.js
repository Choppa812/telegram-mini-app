import { fetchReadWithRetry } from './read-retry.js';
import { isRetiredMarket } from './cross.js';
import { giftSerial } from './value-strategy.js';
import { limitEvidence } from './limit-discovery.js';

const BASE='https://gift-satellite.dev/api';
const normalizedName=s=>typeof s==='string'?s.normalize('NFKC').toLowerCase().replace(/[\s\p{Pd}'’]/gu,''):'';
// An unsupported filter alone is never evidence that a backdrop is absent.
// Check the collection's own nonempty dictionary and cross-check its identity.
function backdropList(collection,detail){
  if(!normalizedName(collection.name)||normalizedName(collection.name)!==normalizedName(detail?.name)||
     collection.telegramId!=null&&String(collection.telegramId)!==String(detail?.telegramId)||
     collection._id!=null&&detail?._id!=null&&detail._id!==collection._id||
     !Array.isArray(detail?.models)||!detail.models.length||!Array.isArray(detail?.backdrops)||!detail.backdrops.length)return null;
  const names=detail.backdrops.map(b=>b?.name);
  if(names.some(n=>typeof n!=='string'||!n.trim())||new Set(names).size!==names.length)return null;
  return names;
}
const summary=rows=>{
  const prices=rows.map(r=>Number(r.normalizedPrice)).sort((a,b)=>a-b);
  return {count:rows.length,q1:prices.length?prices[Math.floor((prices.length-1)*.25)]:null,
    median:prices.length?prices[Math.floor((prices.length-1)*.5)]:null};
};
function combinationSummary(items){
  const prices=items.map(row=>Number(row.normalizedPrice)).filter(Number.isFinite).sort((a,b)=>a-b);
  return {low:prices[Math.floor((prices.length-1)*.1)],
    latest:Math.max(...items.map(row=>Date.parse(row.soldAt)))};
}
function observedModels(items){
  const seen=new Set(),prices=[];
  for(const item of items){
    const serial=giftSerial(item)?.replace(/^.*-(\d+)$/,'serial:$1');
    if(!serial||seen.has(serial))continue;
    seen.add(serial);prices.push(Number(item.normalizedPrice));
  }
  prices.sort((a,b)=>a-b);
  return {distinctWeek:prices.length,distinctMedian:prices[Math.floor((prices.length-1)/2)]??null};
}

// Read-only inventory and sales discovery. A scan is not a trading plan.
export async function scanCatalog(key,{fetcher=fetch,pause=ms=>new Promise(r=>setTimeout(r,ms)),
  now=Date.now(),maxPages=10000,onCollection=async()=>{},offset=0,limit=Infinity,backdrop,historyOnly=false,limitDiscovery=false,allMarkets=false,filterLocally=false,modelOffset=0,modelTake=0}={}) {
  if(!key)throw new Error('API_KEY_MISSING');
  const request=async(path,body)=>{
    // Same history and collection pacing as the independent catalogue scan.
    await pause(limitDiscovery&&historyOnly?(body?600:300):1500);
    const response=await fetchReadWithRetry(new URL(BASE+path),{
      method:body?'POST':'GET',redirect:'error',headers:{Authorization:`Token ${key}`,
      Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},
      ...(body?{body:JSON.stringify(body)}:{})},fetcher,pause);
    if(!response.ok)throw new Error(`READ_HTTP_${response.status}`);
    return response.json();
  };
  const catalog=await request('/gift/collections');
  if(!Array.isArray(catalog)||catalog.some(c=>typeof c?.name!=='string'))throw new Error('INVALID_CATALOG');
  if(!Number.isInteger(offset)||offset<0||!(limit===Infinity||Number.isInteger(limit)&&limit>0))throw new Error('INVALID_SCAN_RANGE');
  const result={startedAt:new Date(now).toISOString(),catalogTotal:catalog.length,offset,collections:[],complete:false,writesPerformed:0};
  for(const collection of catalog.slice(offset,offset+limit)){
    const row={collection:collection.name,complete:false,models:[],backdrops:[],combinations:[],pages:0};
    try{
      // Discovery needs trades, not the list of unsold variants. Some collections
      // have a valid history even when their attribute dictionary is unavailable.
      if(historyOnly)row.historyOnly=true;
      else{
        const detail=await request('/gift/collection/'+encodeURIComponent(collection.name));
        if(!Array.isArray(detail?.models)||!Array.isArray(detail?.backdrops))throw new Error('INVALID_ATTRIBUTES');
        row.models=detail.models.map(m=>({name:m.name,day:summary([]),week:summary([])}));
        row.backdrops=detail.backdrops.map(b=>b.name);
      }
      let dictionary,group;
      if(filterLocally&&historyOnly&&backdrop==='Black'){
        let detail;
        try{detail=await request('/gift/collection/'+encodeURIComponent(collection.name));dictionary=backdropList(collection,detail);}
        catch(error){if(['READ_HTTP_401','READ_HTTP_403'].includes(error.message))throw error;}
        row.dictionary=dictionary?.length??0;
        row.hasExactBlack=dictionary?dictionary.includes('Black'):null;
        if(modelTake&&row.hasExactBlack){
          const names=detail.models.map(m=>m?.name).sort();
          if(!Number.isInteger(modelOffset)||modelOffset<0||modelOffset>=names.length||
             !Number.isInteger(modelTake)||modelTake<1||modelTake>100||new Set(names).size!==names.length||
             names.some(name=>typeof name!=='string'||!name.trim()))throw Error('INVALID_ATTRIBUTES');
          group=names.slice(modelOffset,modelOffset+modelTake);
          row.partition={names,start:modelOffset,end:modelOffset+group.length};
        }
      }
      const sales=[],seen=new Set();let oldest=Infinity;
      for(let page=0;page<maxPages;page++){
        const data=await request('/history/'+encodeURIComponent(collection.name),{page,pageSize:20,sortBy:'date',
          ...(group?{models:group,backdrops:['Black']}:backdrop&&!filterLocally?{backdrops:[backdrop]}:{})});
        if(!Array.isArray(data?.content))throw new Error('INVALID_HISTORY');
        if(filterLocally&&(data.error||data.success===false||data.ok===false||data.content.length>20||
           (data.page?.number!=null&&data.page.number!==page)))throw Error('INVALID_HISTORY');
        if(filterLocally&&page===0&&row.hasExactBlack===false&&data.content.length>0&&
           !dictionary.some(n=>n.trim().toLowerCase()==='black')&&
           data.content.every(s=>s?._id&&Number.isFinite(Date.parse(s.soldAt))&&dictionary.includes(s.backdropName)&&
             normalizedName(s.collectionName)===normalizedName(collection.name))){
          // A verified absence is its own result, not a complete sales history.
          row.excludedBlack=true;row.observedSales=0;break;
        }
        // The unfiltered feed may order trades within a page differently.
        // Page boundaries, IDs and the entire last page remain mandatory.
        if(filterLocally)data.content.sort((a,b)=>Date.parse(b.soldAt)-Date.parse(a.soldAt));
        const times=data.content.map(s=>Date.parse(s.soldAt));
        if(times.some(t=>!Number.isFinite(t))||times.some((t,i)=>i&&t>times[i-1]))throw new Error('UNSORTED_HISTORY');
        const before=seen.size;
        row.pages++;
        for(let i=0;i<data.content.length;i++){
          const sale=data.content[i],id=sale._id;
          if(group&&(!group.includes(sale.modelName)||sale.backdropName!=='Black'||
            normalizedName(sale.collectionName)!==normalizedName(collection.name)))throw new Error('INVALID_HISTORY');
          if(typeof id!=='string'||!id)throw new Error('MISSING_SALE_ID');
          // A new trade at the front of the book can repeat a page boundary.
          // Only previously identified trades may be newer than that boundary.
          if(seen.has(id))continue;
          if(times[i]>oldest)throw new Error('UNSORTED_HISTORY');
          seen.add(id);
          if(times[i]>now||times[i]<now-7*86400000||historyOnly&&isRetiredMarket(sale.market))continue;
          if(typeof sale.backdropName!=='string'||!sale.backdropName.trim())throw new Error('INVALID_HISTORY');
          if(backdrop&&sale.backdropName!==backdrop)continue;
          if(filterLocally&&sale.collectionName!=null){
            const normalize=s=>String(s).normalize('NFKC').toLowerCase().replace(/[\s\p{Pd}'’]/gu,'');
            if(normalize(sale.collectionName)!==normalize(collection.name))throw new Error('INVALID_HISTORY');
          }
          const price=Number(sale.normalizedPrice);
          if(typeof sale.modelName!=='string'||!sale.modelName.trim()||!Number.isFinite(price)||price<=0)throw new Error('INVALID_HISTORY');
          sales.push(sale);
        }
        if(before===seen.size&&data.content.length>=20)throw new Error('UNSORTED_HISTORY');
        oldest=Math.min(oldest,times.at(-1)??oldest);
        if(filterLocally&&data.content.length===0&&Number(data.page?.totalElements)>page*20)
          throw new Error('INVALID_HISTORY');
        if(group&&data.content.length<20&&data.page?.totalElements===page*20+data.content.length){row.complete=true;break;}
        if(filterLocally?(data.content.length===0||times[0]<now-7*86400000):
           data.content.length<20||oldest<now-7*86400000){row.complete=true;break;}
      }
      for(const model of row.models){const matching=sales.filter(s=>s.modelName===model.name);
        model.week=summary(matching);model.day=summary(matching.filter(s=>Date.parse(s.soldAt)>=now-86400000));}
      const groups=new Map();
      for(const sale of sales){const k=JSON.stringify([sale.modelName,sale.backdropName]);
        if(!groups.has(k))groups.set(k,[]);groups.get(k).push(sale);}
      row.combinations=[...groups].map(([k,items])=>{
        const [model,backdrop]=JSON.parse(k);
        const result={model,backdrop,week:summary(items),day:summary(items.filter(s=>Date.parse(s.soldAt)>=now-86400000)),
          discovery:combinationSummary(items),...observedModels(items)};
        if(limitDiscovery&&row.complete&&backdrop==='Black')
          result.limitEvidence=limitEvidence({collection:row.collection,model,backdrop},items,now,allMarkets);
        return result;
      });
      row.observedSales=sales.length;
      if(!row.complete&&!row.excludedBlack)row.error='PAGE_LIMIT_REACHED';
    }catch(error){row.complete=false;row.error=/^(READ_HTTP_\d{3}|INVALID_ATTRIBUTES|INVALID_HISTORY|UNSORTED_HISTORY|MISSING_SALE_ID)$/.test(error.message)?error.message:'READ_FAILED';}
    result.collections.push(row);await onCollection(row,result);
  }
  result.complete=result.collections.every(c=>c.complete);
  result.nextOffset=offset+result.collections.length<catalog.length?offset+result.collections.length:null;
  result.catalogComplete=!historyOnly&&offset===0&&result.nextOffset===null&&result.complete;
  return result;
}
