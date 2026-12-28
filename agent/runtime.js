import { randomUUID, timingSafeEqual } from 'node:crypto';
import { menuKeyboard } from './bot-menu.js';

export function sameSecret(actual, expected) {
  if (typeof actual !== 'string' || !expected) return false;
  const a = Buffer.from(actual), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function runtime(env = process.env, fetcher = fetch) {
  env = { ...env, UPSTASH_REDIS_REST_URL: env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL, UPSTASH_REDIS_REST_TOKEN: env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN };
  const required = ['CONTROL_BOT_TOKEN', 'CONTROL_OWNER_ID', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN'];
  if (required.some(key => !env[key])) throw new Error('CONTROL_CONFIGURATION_MISSING');
  if (!/^\d+$/.test(env.CONTROL_OWNER_ID)) throw new Error('INVALID_OWNER');
  const redisUrl = new URL(env.UPSTASH_REDIS_REST_URL);
  if (redisUrl.protocol !== 'https:') throw new Error('INVALID_STORE_URL');
  const redis = async (...command) => {
    const response = await fetcher(redisUrl, { method: 'POST', headers: { Authorization: `Bearer ${env.UPSTASH_REDIS_REST_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(command), signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error('STORE_UNAVAILABLE');
    const data = await response.json();
    if (data.error) throw new Error('STORE_COMMAND_FAILED');
    return data.result;
  };
  const prefix = `satellite-control:${env.CONTROL_OWNER_ID}:`;
  const decode = value => typeof value === 'string' ? JSON.parse(value) : value;
  const tradesKey = prefix+'trades';
  const draftKey = id => prefix+'sale-preview:'+id;
  const tradeLease = prefix+'trade-scan-lease';
  const bidLease = prefix+'bid-write-lease';
  const store = {
    getLearning:async()=>decode(await redis('GET',prefix+'forecast-v1')),
    saveLearning:memo=>redis('EVAL',"if redis.call('GET',KEYS[1])~='0' then return 0 end; redis.call('SET',KEYS[2],ARGV[1],'EX',7776000); return 1",2,prefix+'paused',prefix+'forecast-v1',JSON.stringify(memo)),
    // Explicit, production-only policy, independent of both pause and Telegram's global buy switch.
    marketBased:env.BLACK_AUTOPILOT==='weekly-v1'&&env.VERCEL_ENV==='production',
    allMarkets:env.BLACK_AUTOPILOT==='weekly-v1'&&env.VERCEL_ENV==='production',
    isAutopilotEnabled:async()=>env.BLACK_AUTOPILOT==='weekly-v1'&&env.VERCEL_ENV==='production'&&
      [null,'1'].includes(await redis('GET',prefix+'auto-weekly')),
    setAutopilot:async(id,enabled)=>redis('EVAL',"local old=redis.call('GET',KEYS[1]); if old and tonumber(old)>=tonumber(ARGV[1]) then return 0 end; redis.call('SET',KEYS[1],ARGV[1]); redis.call('SET',KEYS[2],ARGV[2]); return 1",2,prefix+'auto-weekly-update',prefix+'auto-weekly',String(id),enabled?'1':'0'),
    acquirePaperLease: async () => {
      const token=randomUUID();
      return await redis('SET',prefix+'paper-lock',token,'NX','EX',330)?token:null;
    },
    releasePaperLease: token => redis('EVAL',"if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end; return 0",1,prefix+'paper-lock',token),
    getPaper: async()=>decode(await redis('GET',prefix+'paper-state')),
    getPaperJob: async()=>decode(await redis('GET',prefix+'paper-job')),
    savePaperJob: job=>redis('SET',prefix+'paper-job',JSON.stringify(job),'EX',86400),
    paperSince: async()=>Number(await redis('GET',prefix+'paper-since')||0),
    savePaperSlice: (id,index,data)=>redis('SET',prefix+'paper-slice:'+id+':'+index,JSON.stringify(data),'EX',25200),
    readPaperSlices: async(id,count)=>{
      const result=[];
      for(let i=0;i<count;i+=10){
        const keys=Array.from({length:Math.min(count-i,10)},(_,j)=>prefix+'paper-slice:'+id+':'+(i+j));
        result.push(...(await redis('MGET',...keys)).map(decode));
      }
      return result;
    },
    finishPaper: (state,token,since)=>redis('EVAL',`
      if redis.call('GET',KEYS[1])~=ARGV[1] or redis.call('GET',KEYS[2])~='0' then return 0 end
      if (redis.call('GET',KEYS[3]) or '0')~=ARGV[2] then return 0 end
      redis.call('SET',KEYS[4],ARGV[3])
      redis.call('DEL',KEYS[5])
      return 1`,5,prefix+'paper-lock',prefix+'paused',prefix+'paper-since',prefix+'paper-state',prefix+'paper-job',
      token,String(since),JSON.stringify(state)),
    acquireBidLease: async () => {
      const token=randomUUID();
      return await redis('SET',bidLease,token,'NX','EX','310') ? token : null;
    },
    releaseBidLease: token => redis('EVAL',"if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end; return 0",1,bidLease,token),
    getTrades: async () => (await redis('HVALS',tradesKey)).map(decode),
    getTrade: async id => decode(await redis('HGET',tradesKey,id)),
    addTrade: row => redis('HSETNX',tradesKey,row.id,JSON.stringify(row)),
    saveSaleDraft: (id,draft) => redis('SET',draftKey(id),JSON.stringify(draft),'EX','1800'),
    getSaleDraft: async id => decode(await redis('GET',draftKey(id))),
    updateTrade: (id,version,change,token='') => redis('EVAL',`
      local raw=redis.call('HGET',KEYS[1],ARGV[1])
      if not raw then return 0 end
      local row=cjson.decode(raw)
      if (row.version or 0)~=tonumber(ARGV[2]) then return 0 end
      if ARGV[4]~='' then
        local draft=redis.call('GET',KEYS[2])
        if not draft or cjson.decode(draft).token~=ARGV[4] then return 0 end
      end
      for k,v in pairs(cjson.decode(ARGV[3])) do row[k]=v end
      row.version=tonumber(ARGV[2])+1
      redis.call('HSET',KEYS[1],ARGV[1],cjson.encode(row))
      redis.call('DEL',KEYS[2])
      return 1`,2,tradesKey,draftKey(id),id,version,JSON.stringify(change),token),
    getPurchaseCursor: async () => decode(await redis('GET',prefix+'purchases-cursor')),
    savePurchaseCursor: value => redis('SET',prefix+'purchases-cursor',JSON.stringify(value)),
    purchaseNotified: id => redis('SISMEMBER',prefix+'purchases-notified',id),
    markPurchaseNotified: id => redis('SADD',prefix+'purchases-notified',id),
    acquireTradeScan: async () => {
      const token=randomUUID();
      return await redis('SET',tradeLease,token,'NX','EX','310') ? token : null;
    },
    releaseTradeScan: token => redis('EVAL',"if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end; return 0",1,tradeLease,token),
    getActiveResearchPlan: async () => decode(await redis('GET',prefix+'active-research-plan')),
    saveActiveResearchPlan: row => redis('SET',prefix+'active-research-plan',JSON.stringify(row)),
    getResearchRun: async () => decode(await redis('GET',prefix+'research-run')),
    saveResearchRun: row => redis('SET',prefix+'research-run',JSON.stringify(row),'EX','604800'),
    getChancesRun: async () => decode(await redis('GET',prefix+'buy-chances-run')),
    saveChancesRun: row => redis('SET',prefix+'buy-chances-run',JSON.stringify(row),'EX','86400'),
    saveMarketObservation: (runId, snapshot) => redis('EVAL',
      "redis.call('HSET',KEYS[1],ARGV[1],ARGV[2]); redis.call('EXPIRE',KEYS[1],691200); return 1",
      1,prefix+'observations:'+new Date(snapshot.accountAt).toISOString().slice(0,10),`${runId}:${snapshot.slotId}`,JSON.stringify(snapshot)),
    getMarketObservations: async now => {
      const dates=Array.from({length:8},(_,i)=>new Date(now-i*86400000).toISOString().slice(0,10));
      const values=await Promise.all(dates.map(date=>redis('HVALS',prefix+'observations:'+date)));
      return values.flat().map(decode).filter(row=>row.accountAt>=now-7*86400000&&row.accountAt<=now);
    },
    acquireChancesLease: async () => {
      const token=randomUUID();
      return await redis('SET',prefix+'buy-chances-lease',token,'NX','EX','330') ? token : null;
    },
    releaseChancesLease: token=>redis('EVAL',"if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end; return 0",1,prefix+'buy-chances-lease',token),
    acquireCatalogLease: async () => {const token=randomUUID();return await redis('SET',prefix+'catalog-lease',token,'NX','EX','330')?token:null;},
    releaseCatalogLease: token=>redis('EVAL',"if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end; return 0",1,prefix+'catalog-lease',token),
    getCatalogRun: async () => decode(await redis('GET',prefix+'catalog-run')),
    getCatalogRows: async total=>{
      const rows=[];for(let i=0;i<total;i+=4){const values=await redis('MGET',...Array.from({length:Math.min(4,total-i)},(_,j)=>prefix+'catalog:'+(i+j)));rows.push(...values.map(decode));}return rows;
    },
    saveCatalogRun: row => redis('SET',prefix+'catalog-run',JSON.stringify(row),'EX','604800'),
    claimCatalogStep: (run,index) => redis('SET',prefix+'catalog-step:'+run+':'+index,'1','NX','EX','604800'),
    saveCatalogCollection: (index,row) => redis('SET', prefix+'catalog:'+index, JSON.stringify(row), 'EX','604800'),
    // Missing state is paused. Unavailable storage throws and prevents writes.
    isPaused: async () => (await redis('GET', `${prefix}paused`)) !== '0',
    isPortfolioEnabled: async () => (await redis('GET', `${prefix}portfolio-enabled`)) === '1',
    enablePortfolio: () => redis('SET', `${prefix}portfolio-enabled`, '1'),
    isCompetitiveOneShotDone: async () => (await redis('GET', `${prefix}competitive-one-shot-done`)) === '1',
    finishCompetitiveOneShot: () => redis('SET', `${prefix}competitive-one-shot-done`, '1'),
    claimCompetitive: async updateId => {
      const lease = randomUUID();
      const ok = await redis('EVAL', "if redis.call('EXISTS',KEYS[1])==1 or redis.call('EXISTS',KEYS[2])==1 then return 0 end; redis.call('SET',KEYS[1],ARGV[1],'EX','600'); redis.call('SET',KEYS[2],'1','EX','86400'); return 1", 2, `${prefix}competitive-lease`, `${prefix}competitive-update:${updateId}`, lease);
      return ok ? lease : null;
    },
    releaseCompetitive: lease => redis('EVAL', "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end; return 0", 1, `${prefix}competitive-lease`, lease),
    claimFullPortfolio: async updateId => {
      const lease = randomUUID();
      const ok = await redis('EVAL', "if redis.call('EXISTS',KEYS[1])==1 or redis.call('EXISTS',KEYS[2])==1 then return 0 end; redis.call('SET',KEYS[1],ARGV[1],'EX','600'); redis.call('SET',KEYS[2],'1','EX','86400'); return 1", 2, `${prefix}full-portfolio-lease`, `${prefix}full-portfolio-update:${updateId}`, lease);
      return ok ? lease : null;
    },
    releaseFullPortfolio: lease => redis('EVAL', "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end; return 0", 1, `${prefix}full-portfolio-lease`, lease),
    command: async (id, paused) => redis('EVAL', "local old=redis.call('GET',KEYS[1]); if old and tonumber(old)>=tonumber(ARGV[1]) then return 0 end; if ARGV[2]=='0' and redis.call('GET',KEYS[2])~='0' then redis.call('SET',KEYS[3],ARGV[3]) end; redis.call('SET',KEYS[1],ARGV[1]); redis.call('SET',KEYS[2],ARGV[2]); return 1", 3, `${prefix}update`, `${prefix}paused`, prefix+'paper-since', String(id), paused ? '1' : '0', String(Date.now())),
    getReport: async () => decode(await redis('GET', `${prefix}report`)),
    getDailySlots: async day => decode(await redis('GET',prefix+'daily-slots:'+day)),
    saveDailySlots: (day,state) => redis('SET',prefix+'daily-slots:'+day,JSON.stringify(state),'EX','259200'),
    getLastSuccessfulReport: async () => decode(await redis('GET', `${prefix}last-successful-report`)),
    saveLastSuccessfulReport: report => redis('SET', `${prefix}last-successful-report`, JSON.stringify({date:report.date})),
    saveReport: report => redis('SET', `${prefix}report`, JSON.stringify(report)),
    getDayReport: async day => decode(await redis('GET', `${prefix}result:${day}`)),
    saveDayReport: (day, report) => redis('SET', `${prefix}result:${day}`, JSON.stringify(report), 'EX', '259200'),
    claimDay: async day => {
      const lease = randomUUID();
      const ok = await redis('EVAL', "if redis.call('EXISTS',KEYS[1])==1 then return 0 end; if redis.call('SET',KEYS[2],ARGV[1],'NX','EX',ARGV[2]) then return 1 end; return 0", 2, `${prefix}done:${day}`, `${prefix}lease:${day}`, lease, '600');
      return ok ? lease : null;
    },
    finishDay: day => redis('SET', `${prefix}done:${day}`, '1', 'EX', '259200'),
    releaseDay: (day, lease) => redis('EVAL', "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end; return 0", 1, `${prefix}lease:${day}`, lease),
  };
  const telegram = async (method,payload={}) => {
    const response = await fetcher(`https://api.telegram.org/bot${env.CONTROL_BOT_TOKEN}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error('TELEGRAM_REQUEST_FAILED');
    const data=await response.json();
    if(!data.ok)throw new Error('TELEGRAM_REQUEST_FAILED');
    return data.result;
  };
  const send = (text,options={}) => telegram('sendMessage',{chat_id:env.CONTROL_OWNER_ID,text,
    reply_markup:options.reply_markup||menuKeyboard()});
  return { ownerId: env.CONTROL_OWNER_ID, store, send, telegram };
}
