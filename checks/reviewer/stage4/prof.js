const fs=require("fs"),d="/tmp/rev-prof-8125/";const f=fs.readdirSync(d).map(x=>d+x).sort((a,b)=>fs.statSync(b).size-fs.statSync(a).size)[0];
const p=JSON.parse(fs.readFileSync(f));const by=new Map(p.nodes.map(n=>[n.id,n]));const par=new Map();p.nodes.forEach(n=>(n.children||[]).forEach(c=>par.set(c,n.id)));
const self={},tot={};p.samples.forEach((id,i)=>{const dt=p.timeDeltas[i]/1000;const chain=[];for(let x=id;x;x=par.get(x))chain.push(by.get(x).callFrame);
if(!chain.some(c=>c.functionName==="plan"&&c.url.endsWith("planner/index.ts")))return;const k=c=>c.functionName+" "+c.url.split("/").pop()+":"+(c.lineNumber+1);
self[k(chain[0])]=(self[k(chain[0])]||0)+dt;new Set(chain.map(k)).forEach(x=>tot[x]=(tot[x]||0)+dt)});
for(const [n,o] of [["total",tot],["self",self]]){console.log(n);Object.entries(o).sort((a,b)=>b[1]-a[1]).slice(0,14).forEach(([k,v])=>console.log("  ",v.toFixed(0),k))}
