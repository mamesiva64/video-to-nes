/* 太鼓の録音（DMC）を計算で作る。1ビットで上下2ずつ動く。外の素材は使わない。
   待っているときの高さ BASE を低めにする（高いと三角波とノイズが小さく聞こえる）。山は上へ、谷は 0 まで使う */
const R=1789773/54,BASE=24,TAU=2*Math.PI;let sd=11;const rnd=()=>(sd=sd*16807%2147483647)/2147483647*2-1;
const enc=(bytes,f)=>{const n=bytes*8,b=Buffer.alloc(bytes);let l=BASE;for(let i=0;i<n;i++){const t=i/R,left=(n-i)/R,k=Math.min(1,left/.012),y=BASE+(f(t)-BASE)*k;if(y>l){if(l<=125)l+=2;b[i>>3]|=1<<(i&7)}else if(l>=2)l-=2}return{lev:BASE,b}};
const sweep=(a,b,tau)=>{let ph=0,pt=0;return t=>{ph+=(b+(a-b)*Math.exp(-t/tau))*(t-pt);pt=t;return Math.sin(TAU*ph)}};
const kick=sweep(230,47,.022),sn1=sweep(330,178,.02),sn2=sweep(520,290,.015),tom=sweep(210,112,.05);let lp=0,lq=0;
const S={
 kick:enc(529,t=>{const e=Math.exp(-t/.055);return BASE+40*e*(kick(t)+.42)+(t<.0012?16:0)}),
 snare:enc(689,t=>{const e=Math.exp(-t/.05),n=Math.exp(-t/.06);lp+=.32*(rnd()-lp);lq+=.09*(lp-lq);return BASE+10+27*e*sn1(t)+11*Math.exp(-t/.03)*sn2(t)+115*n*(lp-lq)}),
 tom:enc(625,t=>{const e=Math.exp(-t/.06);return BASE+30*e*(tom(t)+.3)+(t<.001?12:0)}),
 clang:enc(625,t=>{const e=Math.exp(-t/.07);return BASE+10+e*(9*Math.sin(TAU*523*t)+7*Math.sin(TAU*811*t)+5*Math.sin(TAU*1307*t)+4*Math.sin(TAU*1911*t)*Math.exp(-t/.02))+(t<.002?12:0)}),
};
module.exports={S,BASE,R};
