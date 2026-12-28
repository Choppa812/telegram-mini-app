// Stored proof is screened again at publication. Each write independently
// reads raw sales and books and recomputes from scratch for the same scope.
import {LISTING_MARKETS} from './cross.js';
const positive=x=>Number.isFinite(x)&&x>0;
const atLeast=(n,min)=>Number.isSafeInteger(n)&&n>=min;

// Conservative listing price that fits a provider limit including fees.
export const itemPriceForLimit=(limit,{buyFee,transfer})=>
 Math.floor(((limit-transfer)/(1+Math.max(.03,buyFee))+1e-10)*100)/100;
const purchaseTotal=(price,v)=>v.market==='all4'?price:price*(1+Math.max(.03,v.buyFee))+v.transfer;

export function liquidReturn(discount,week,routeWeek,days,recentExits){
 const veryLiquid=week>=8&&routeWeek>=5&&days>=3&&recentExits>=2&&discount===.08;
 return discount===.15 ? .07 : veryLiquid ? .03 : .05;
}

function validCombinedEvidence(v,w,p){
 if(!p||v.mode!=='limit'||v.routeWeek!==v.week||v.coverage!==LISTING_MARKETS.length||
    !atLeast(v.competition,2)||!atLeast(v.askCount,v.competition)||!positive(w.floor)||
    !positive(v.askMedian)||!positive(v.askQ1)||v.askMedian<v.askQ1||v.askQ1<w.floor||
    !Number.isFinite(v.askSpread)||v.askSpread<0||!Number.isFinite(v.spread)||v.spread<v.askSpread||
    v.spread<1-w.floor/v.askMedian||p.median!==w.median||![.08,.10,.15].includes(w.discount)||
    v.spread>=.20&&w.discount<.15||(v.spread>=.08||v.week<8)&&w.discount<.10||
    v.requiredReturn!==p.requiredReturn||p.requiredReturn!==liquidReturn(w.discount,v.week,v.routeWeek,p.days,p.recentExits)||
    ![v.buyFee,v.sellFee,v.transfer,v.delayHours].every(n=>Number.isFinite(n)&&n>=0)||
    v.buyFee<.03||v.buyFee>=1||v.sellFee>=1||v.delayHours>=72)return false;
 const net=v.exit*(1-v.sellFee)-purchaseTotal(v.price,v);
 if(v.market==='all4'&&(!positive(v.itemPrice)||v.itemPrice!==itemPriceForLimit(v.price,v)||
    !positive(v.fair)||v.itemPrice<.75*v.fair||Math.abs(net-v.net)>1e-8))return false;
 return positive(v.price)&&v.price<=w.cap&&w.cap<=Math.min(w.floor,w.median)*(1-w.discount)+1e-8&&
   v.price<=w.floor-.5+1e-8&&positive(v.exit)&&v.exit<w.floor&&positive(v.net)&&
   v.net+1e-8>=1.5&&v.net<=net+1e-8;
}

export function validPoolEvidence(r){
 const v=r?.value,w=r?.weekly,p=w?.proof;
 if(w?.confirmed!==true||!v||r.paperOnly||v.paperOnly)return false;
 if((v.market==='all4')!==(v.allIn===true))return false;
 if((v.market==='all4'||v.market==='all')&&!validCombinedEvidence(v,w,p))return false;
 if(!p)return atLeast(v.entries,1)&&atLeast(v.hits72,1);
 return p.kind==='liquid'&&p.confirmed===true&&p.market===v.market&&p.price===r.ceiling&&
   p.price===v.price&&p.exit===v.exit&&positive(p.median)&&atLeast(p.days,2)&&atLeast(p.weekExits,2)&&
   atLeast(p.recentExits,1)&&atLeast(p.volume,3)&&p.volume===v.week&&p.weekExits===v.demand&&p.weekExits<=v.routeWeek&&
   p.recentExits<=p.weekExits&&p.days<=v.routeWeek&&[.03,.05,.07].includes(p.requiredReturn)&&
   v.net+1e-8>=purchaseTotal(p.price,v)*p.requiredReturn;
}
