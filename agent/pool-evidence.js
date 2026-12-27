// Stored proof is screened again at publication. Each write independently
// reads raw sales and books and recomputes from scratch at the chosen venue.
const positive=x=>Number.isFinite(x)&&x>0;
const atLeast=(n,min)=>Number.isSafeInteger(n)&&n>=min;
export function validPoolEvidence(r){
 const v=r?.value,w=r?.weekly,p=w?.proof;
 if(w?.confirmed!==true||!v||r.paperOnly||v.paperOnly)return false;
 if(!p)return atLeast(v.entries,1)&&atLeast(v.hits72,1);
 return p.kind==='liquid'&&p.confirmed===true&&p.market===v.market&&p.price===r.ceiling&&
   p.price===v.price&&p.exit===v.exit&&positive(p.median)&&atLeast(p.days,2)&&atLeast(p.weekExits,2)&&
   atLeast(p.recentExits,1)&&atLeast(p.volume,3)&&p.volume===v.week&&p.weekExits===v.demand&&p.weekExits<=v.routeWeek&&
   p.recentExits<=p.weekExits&&p.days<=v.routeWeek&&[.03,.05,.07].includes(p.requiredReturn)&&
   v.net+1e-8>=(p.price*(1+Math.max(.03,v.buyFee))+v.transfer)*p.requiredReturn;
}
