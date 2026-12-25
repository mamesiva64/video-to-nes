/* カラー（実験版）。色つきの映像 → 8x8 のマスごとの絵柄と、色の組。core.js のあとに読む
   同時に出せるのは、黒と、3色ずつの組が4つ（13色）。マスごとに組を1つ選ぶ。横の細かさは半分（2ドットで1つの点）
   1. 場面に分ける（急に変わった所。長い場面は 90 コマごと）
   2. 場面ごとに、色の組を選ぶ。2色を網点で混ぜた色も数に入れて、ずれがいちばん小さくなる組を探す
   3. マスごとに組を選び、点ごとに網点の決まり（2x2）で色を置く。わずかな変化では、前の色を変えない */
(function(root,f){if(typeof module==='object'&&module.exports)module.exports=f(require('./core.js'),require('../nes.js').PALETTE);else f(root.BW,root.NESPAL||root.NES.PALETTE)})(typeof self!=='undefined'?self:this,function(BW,PALETTE){
const NC=896,XW=128,XH=224;
/* 使う色。黒は $0F だけ。同じに見える灰色と、テレビで困る $0D は外す */
const COL=[0x0f];for(let i=0;i<64;i++){if((i&15)>13||i===0x0d||i===0x1d||i===0x20||(i&15)===13&&i!==0x2d&&i!==0x3d)continue;COL.push(i)}
const RGB=COL.map(i=>[1,3,5].map(k=>parseInt(PALETTE[i].slice(k,k+2),16)));RGB[0]=[0,0,0];
/* 目の感じ方に寄せた3つの数。明るさを重く、混ぜた色は足し算で出る */
const vec=(r,g,b)=>{const y=.3*r+.59*g+.11*b;return[y,(r-y)*1.05,(b-y)*.8]},V=RGB.map(c=>vec(...c)),NK=COL.length;
const MIX=[0,.25,.5,.75],NOISE=.15;
/* 色の升目（各 5 ビット）ごとに、2色の混ぜ方でいちばん近い物 */
const binV=b=>vec((b>>10)*8.226,(b>>5&31)*8.226,(b&31)*8.226);
const pairCost=(t,a,b)=>{let best=1e9,m=0;const A=V[a],B=V[b],n=a===b?1:4;let d=0;if(n>1)for(let k=0;k<3;k++)d+=(A[k]-B[k])**2;for(let i=0;i<n;i++){const x=MIX[i];let e=x*(1-x)*d*NOISE*(d>9000?2.2:1);for(let k=0;k<3;k++)e+=(t[k]-A[k]*(1-x)-B[k]*x)**2;if(e<best){best=e;m=i}}pairCost.m=m;return best};
const PT=new Map();/* 升目 → 全部の2色の組のずれ */
const table=b=>{let t=PT.get(b);if(!t){t=new Float32Array(NK*NK);const v=binV(b);for(let i=0;i<NK;i++)for(let j=i;j<NK;j++)t[i*NK+j]=t[j*NK+i]=Math.min(pairCost(v,i,j),i===j?1e9:pairCost(v,j,i));if(PT.size>6000)PT.clear();PT.set(b,t)}return t};
class Col{
 constructor(o={}){this.o={hys:12,sat:1.2,...o};this.buf=[];this.C=[];this.Q=[];this.pals=[];this.nf=0;this.th=null;this.pal=null;this.ref=new Float32Array(XW*XH*3).fill(-99);this.pq=new Uint8Array(NC)}
 /* 1コマ入れる。px：256x224 の RGB か RGBA、step：3 か 4 */
 push(px,step=4){const s=this.o.sat,f=new Uint8Array(XW*XH*3),th=new Float32Array(16*14*3);for(let y=0,i=0,p=0;y<XH;y++)for(let x=0;x<XW;x++,i+=3,p+=step*2){let r=(px[p]+px[p+step])/2,g=(px[p+1]+px[p+step+1])/2,b=(px[p+2]+px[p+step+2])/2;const l=.3*r+.59*g+.11*b;r=l+(r-l)*s;g=l+(g-l)*s;b=l+(b-l)*s;f[i]=r<0?0:r>255?255:r;f[i+1]=g<0?0:g>255?255:g;f[i+2]=b<0?0:b>255?255:b;const k=((y>>4)*16+(x>>3))*3;th[k]+=f[i];th[k+1]+=f[i+1];th[k+2]+=f[i+2]}
  let d=0;if(this.th)for(let i=0;i<th.length;i++)d+=Math.abs(th[i]-this.th[i])/128;d/=th.length;const cut=this.th&&d>22;if(this.buf.length&&(cut||this.buf.length>=90))this.flush(cut);this.th=th;this.buf.push(f)}
 end(){if(this.buf.length)this.flush();const n=this.C.length,C=new Int32Array(n*NC*2),Q=new Uint8Array(n*NC);this.C.forEach((c,i)=>C.set(c,i*NC*2));this.Q.forEach((q,i)=>Q.set(q,i*NC));return{C,Q,pals:this.pals,nf:n}}
 flush(cut){this.choose(this.buf);for(const f of this.buf)this.draw(f);this.buf=[];if(cut)this.fresh=true}
 /* ---- 色の組 ---- */
 choose(F){const cells=[],nf=F.length,ns=Math.min(nf,8),seen=new Map();for(let s=0;s<ns;s++){const f=F[Math.floor((s+.5)*nf/ns)];for(let r=0;r<28;r++)for(let c=0;c<32;c++){const m=new Map();for(let y=0;y<8;y++)for(let x=0;x<4;x++){const i=((r*8+y)*XW+c*4+x)*3,b=(f[i]>>3)<<10|(f[i+1]>>3)<<5|f[i+2]>>3;m.set(b,(m.get(b)||0)+1)}const e=[...m].sort((a,b)=>b[1]-a[1]).slice(0,7);const k=e.map(x=>x[0]).sort().join();const q=seen.get(k);if(q)q.w++;else{const z={w:1,e:e.map(([b,n])=>[table(b),n])};seen.set(k,z);cells.push(z)}}}
  /* 重い順に。多すぎるときは、飛び飛びに選ぶ */cells.sort((a,b)=>b.w-a.w);let S=cells;if(S.length>900){const h=S.slice(0,300),r=S.slice(300),st=r.length/600;for(let i=0;i<600;i++){const z=r[Math.floor(i*st)];h.push({w:z.w*st,e:z.e})}S=h}for(const z of S)z.w=Math.pow(z.w,.8);
  const cost=(z,p)=>{let s=0;const a=p[0],b=p[1],c=p[2];for(const[t,n]of z.e){let m=t[0];let v;if((v=t[a])<m)m=v;if((v=t[b])<m)m=v;if((v=t[c])<m)m=v;if((v=t[a*NK+b])<m)m=v;if((v=t[a*NK+c])<m)m=v;if((v=t[b*NK+c])<m)m=v;s+=m*n}return s*z.w};
  const total=P=>S.reduce((s,z)=>s+Math.min(cost(z,P[0]),cost(z,P[1]),cost(z,P[2]),cost(z,P[3])),0);
  const improve=(P,rounds)=>{let last=1e30;for(let it=0;it<rounds;it++){const G=[[],[],[],[]];let tot=0;for(const z of S){let b=0,v=1e30;for(let i=0;i<4;i++){const c=cost(z,P[i]);if(c<v){v=c;b=i}}G[b].push(z);z.v=v;tot+=v}if(tot>last*.997)break;last=tot;
    for(let i=0;i<4;i++){let g=G[i];if(!g.length){/* 使われない組は、いちばん困っているマスにあてる */g=S.slice().sort((a,b)=>b.v-a.v).slice(0,Math.max(4,S.length>>4))}let best=g.reduce((s,z)=>s+cost(z,P[i]),0);for(let k=0;k<3;k++){const q=P[i].slice();for(let c=1;c<NK;c++){q[k]=c;if(P[i].includes(c))continue;let s=0;for(const z of g){s+=cost(z,q);if(s>=best)break}if(s<best){best=s;P[i]=q.slice()}}}}}return total(P)};
  /* はじめの組：暗さと色あいで4つに分けて始める物と、前の場面の組から始める物。良いほうを使う */
  const lit=S.map(z=>{let y=0,n=0;for(const[t,c]of z.e){let m=0;for(let k=1;k<NK;k++)if(t[k]<t[m])m=k;y+=V[m][0]*c;n+=c}return[y/n,z]}).sort((a,b)=>a[0]-b[0]).map(x=>x[1]),near=z=>{const p=[];for(const[t]of z.e){let m=1;for(let k=2;k<NK;k++)if(t[k]<t[m]&&!p.includes(k)||p.includes(m))m=k;if(!p.includes(m))p.push(m);if(p.length===3)break}while(p.length<3)p.push([1,29,40,12].find(x=>!p.includes(x)));return p};
  let P=[.15,.4,.65,.9].map(q=>near(lit[Math.floor(q*(lit.length-1))])),e=improve(P,8);if(this.pal){const O=this.pal.map(p=>p.slice()),e0=total(O);if(e0<e*1.12){P=O;e=e0}else{const e1=improve(O,8);if(e1<e*1.04){P=O;e=e1}}}
  const key=x=>JSON.stringify(x);if(this.pal&&key(P)===key(this.pal))return;
  /* 暗い順に並べ、前の場面と似た組を同じ番号に */P=P.map(p=>p.slice().sort((a,b)=>V[a][0]-V[b][0]));if(this.pal){const L=P.slice(),o=[];for(const q of this.pal){let b=0,v=1e9;L.forEach((p,i)=>{const d=p.reduce((s,c,k)=>s+Math.hypot(V[c][0]-V[q[k]][0],V[c][1]-V[q[k]][1],V[c][2]-V[q[k]][2]),0);if(d<v){v=d;b=i}});o.push(L.splice(b,1)[0])}P=o}
  this.pal=P;this.err=e;this.lut=P.map(()=>new Int32Array(32768).fill(-1));this.lc=P.map(()=>new Float32Array(32768));this.pals.push({f:this.nf,c:P.flat().map(c=>COL[c])})}
 /* 升目 b を組 p で出すときの混ぜ方。下から：色1 色2 混ぜ方 */
 look(p,b){const v=binV(b),q=[0,...this.pal[p]];let e=1e9,r=0;for(let i=0;i<4;i++)for(let j=0;j<4;j++){if(j===i?false:j<i&&0)continue;const c=pairCost(v,q[i],q[j]);if(c<e-.01){e=c;r=i|j<<2|pairCost.m<<4}}this.lc[p][b]=e;return this.lut[p][b]=r}
 draw(f){const h2=this.o.hys**2*3,R=this.ref,c=new Int32Array(NC*2),q=new Uint8Array(NC),bin=new Uint16Array(32),fr=this.fresh;this.fresh=false;for(let r=0,n=0;r<28;r++)for(let k=0;k<32;k++,n++){let moved=0;for(let y=0;y<8;y++)for(let x=0;x<4;x++){const i=((r*8+y)*XW+k*4+x)*3,d=(f[i]-R[i])**2+(f[i+1]-R[i+1])**2+(f[i+2]-R[i+2])**2;if(d>h2||fr){R[i]=f[i];R[i+1]=f[i+1];R[i+2]=f[i+2];moved++}bin[y*4+x]=(R[i]>>3)<<10|(R[i+1]>>3)<<5|R[i+2]>>3}
   let bp=0,bv=1e18;for(let p=0;p<4;p++){const L=this.lut[p],E=this.lc[p];let s=0;for(let i=0;i<32;i++){const b=bin[i];if(L[b]<0)this.look(p,b);s+=E[b]}if(p===this.pq[n])s=s*.88-60;if(s<bv){bv=s;bp=p}}
   const L=this.lut[bp];let h=0,l=0;for(let y=0,i=0;y<8;y++)for(let x=0;x<4;x++,i++){const m=L[bin[i]],a=m&3,b=m>>2&3,t=m>>4,T=[[0,2],[3,1]][y&1][x&1],v=T<t?b:a;h=h<<1|v&1;l=l<<1|v>>1}
   c[n*2]=h;c[n*2+1]=l;q[n]=h|l?bp:0;if(h|l)this.pq[n]=bp}this.C.push(c);this.Q.push(q);this.nf++}}
/* マスの絵柄と組 → 256x224 の NES の色番号 */
const paint=(C,at,Q,qa,pal)=>{const o=new Uint8Array(57344);for(let r=0,n=0;r<28;r++)for(let k=0;k<32;k++,n++){const h=C[at+n*2],l=C[at+n*2+1],p=Q[qa+n]*3;for(let y=0,b=31;y<8;y++)for(let x=0;x<4;x++,b--){const v=(h>>>b&1)|(l>>>b&1)<<1,c=v?pal[p+v-1]:15,i=(r*8+y)*256+k*8+x*2;o[i]=o[i+1]=c}}return o};
BW.Col=Col;BW.paint=paint;return{Col,paint,COL}});
