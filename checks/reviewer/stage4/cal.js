// a fixed piece of work every 15 ms; prints any that took over 3x the usual, and each second's slowest
const work=()=>{const t=performance.now();let x=1;const m=new Map();for(let i=0;i<20000;i++){x=(x*1103515245+12345)&0x7fffffff;m.set(x&1023,i)}return performance.now()-t};
for(let i=0;i<300;i++)work();const s=[];for(let i=0;i<100;i++)s.push(work());s.sort((a,b)=>a-b);const usual=s[50];console.log('usual',usual.toFixed(2));
let worst=0,sum=0,n=0,sec=Math.floor(Date.now()/1000);setInterval(()=>{const d=work();const k=Math.floor(Date.now()/1000);if(k!==sec){console.log(sec,(sum/n/usual).toFixed(1),(worst/usual).toFixed(1));sec=k;worst=sum=n=0}worst=Math.max(worst,d);sum+=d;n++},15);
