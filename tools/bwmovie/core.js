/* 映像 → 白黒 → 8x8 の辞書 → MMC5 の ROM。ブラウザでも node でも同じ物を使う（ページは page.html、コマンドは cli.js）
   1. bw    灰色 256x224 を白黒 2 色にする。しきい値・自動・網点・輪郭線
   2. dict  8x8 の絵柄を数え、よく出る物と、ほかと似ていない物を残す。残りは、いちばん似た絵柄に置きかえる
   3. enc   前のコマと同じマスは書かない。容量に入るまで「少しちがうだけなら書きかえない」をゆるめる
   4. rom   再生プログラム・映像・絵柄・音をまとめる */
(function(root,f){if(typeof module==='object'&&module.exports)module.exports=f();else root.BW=f()})(typeof self!=='undefined'?self:this,function(){
const W=256,H=224,NC=896,FPS=60.0988,PERREG=32768,RES=4;
const pc=v=>{v-=v>>>1&0x55555555;v=(v&0x33333333)+(v>>>2&0x33333333);return Math.imul(v+(v>>>4)&0x0f0f0f0f,0x01010101)>>>24};

/* ---- 1 白黒にする ---- opt：mode thr|auto|dot|edge、thr 0〜255、hys ちらつき止め（明るさの変わり方がこれより小さければ、前の色のまま。長くは引きとめない）、neg 逆にする、spk 小さな点を消す */
const HOLD=5;/* 引きとめるコマ数。これがないと、境目に近い明るさの背景に残像が残る */
const B4=[0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5];
class Bin{
 constructor(o={}){this.o={mode:'thr',thr:128,hys:12,neg:false,spk:0,...o};this.prev=null;this.hist=null;this.t=128;this.ref=new Int16Array(W*H);this.n=new Uint8Array(W*H)}
 otsu(g){const h=new Float64Array(256);for(let i=0;i<g.length;i+=3)h[g[i]]++;let n=0;for(let i=0;i<256;i++)n+=h[i];for(let i=0;i<256;i++)h[i]/=n;
  let cut=!this.hist;if(this.hist){let d=0;for(let i=0;i<256;i++)d+=Math.abs(h[i]-this.hist[i]);cut=d>.8}if(cut)this.hist=h;else for(let i=0;i<256;i++)this.hist[i]=this.hist[i]*.85+h[i]*.15;
  const q=this.hist;let mu=0;for(let i=0;i<256;i++)mu+=i*q[i];let w=0,m=0,b=-1,t0=0,t1=0;for(let i=0;i<255;i++){w+=q[i];m+=i*q[i];if(w<1e-6||w>1-1e-6)continue;const v=(mu*w-m)**2/(w*(1-w));if(v>b*1.0000001){b=v;t0=t1=i}else if(v>b*.9999999)t1=i}const t=b<0?128:(t0+t1)/2+1;return this.t=cut?t:this.t*.7+t*.3}
 run(g){/* g：灰色 Uint8 256x224 → 0/1 */const{mode,neg,spk}=this.o,hy=this.o.hys,o=new Uint8Array(W*H),p=hy>0?this.prev:null,R=this.ref,N=this.n;let t=mode==='auto'?this.otsu(g):this.o.thr;
  /* i のドットを、値 v と境目 T で決める。境目をまたいでも、またぐ前の値 R からの差が小さいうちは、少しの間だけ前の色を保つ */
  const set=(i,v,T)=>{let b=v>=T?1:0;if(p&&b!==p[i]&&Math.abs(v-R[i])<=hy&&N[i]<HOLD){N[i]++;b=p[i]}else{R[i]=v;N[i]=0}o[i]=b};
  if(mode==='edge'){for(let y=1;y<H-1;y++)for(let x=1;x<W-1;x++){const i=y*W+x,a=g[i-W-1],b=g[i-W],c=g[i-W+1],d=g[i-1],e=g[i+1],f=g[i+W-1],h=g[i+W],k=g[i+W+1],q=Math.abs(c+2*e+k-a-2*d-f)+Math.abs(f+2*h+k-a-2*b-c),T=(256-t)*1.6;set(i,q,T+.01)}}
  else if(mode==='dot')for(let y=0,i=0;y<H;y++)for(let x=0;x<W;x++,i++){const T=t+(B4[(y&3)<<2|x&3]-7.5)*8;set(i,g[i],T+.01)}
  else for(let i=0;i<g.length;i++)set(i,g[i],t);
  this.prev=o;let r=o;if(neg){r=new Uint8Array(o.length);for(let i=0;i<o.length;i++)r[i]=o[i]^1}return r}}
/* 0/1 の絵 → 8x8 ごとの上32・下32ビット（左上が最上位） */
const cells=(b,out,at,spk=0)=>{for(let r=0;r<28;r++)for(let c=0;c<32;c++){let h=0,l=0,i=(r*8)*W+c*8;for(let y=0;y<8;y++,i+=W){let v=0;for(let x=0;x<8;x++)v=v<<1|b[i+x];if(y<4)h=h<<8|v;else l=l<<8|v}if(spk){const n=pc(h)+pc(l);if(n<=spk)h=l=0;else if(n>=64-spk)h=l=-1}out[at++]=h;out[at++]=l}};
const pixels=(C,at)=>{const o=new Uint8Array(W*H);for(let r=0;r<28;r++)for(let c=0;c<32;c++,at+=2)for(let y=0;y<8;y++){const v=(y<4?C[at]>>>24-y*8:C[at+1]>>>24-(y-4)*8)&255;for(let x=0;x<8;x++)o[(r*8+y)*W+c*8+x]=v>>7-x&1}return o};

/* ---- 画面の大半が入れかわるコマでは、色のほうを逆にする ---- */
const flips=(C,nf)=>{const inv=new Uint8Array(nf);let s=0;for(let f=0;f<nf;f++){if(f){let a=0,b=0;const m=s?-1:0;for(let i=0;i<NC*2;i+=2){const p=C[(f-1)*NC*2+i]^(inv[f-1]?-1:0),q=C[(f-1)*NC*2+i+1]^(inv[f-1]?-1:0),x=C[f*NC*2+i]^m,y=C[f*NC*2+i+1]^m;if(x!==p||y!==q)a++;if(~x!==p||~y!==q)b++}if(b+150<a)s^=1}inv[f]=s}
 for(let f=0;f<nf;f++)if(inv[f])for(let i=f*NC*2,e=i+NC*2;i<e;i++)C[i]=~C[i];return inv};

/* 映像の大きさの、多めの見つもり（変わったマスの数から）。空いた分を音に回すために使う */
const guess=(C,nf,Q)=>{let n=0;for(let i=NC;i<nf*NC;i++)if(C[i*2]!==C[(i-NC)*2]||C[i*2+1]!==C[(i-NC)*2+1]||Q&&Q[i]!==Q[i-NC])n++;return n*(Q?2.6:2)+nf*8+NC*2};
/* ---- 数える ---- */
class Count{constructor(cap=1<<16){this.m=0;this.n=0;this.grow(cap)}
 grow(cap){const oh=this.h,ol=this.l,oc=this.c,n=this.n;this.cap=cap;this.t=new Int32Array(cap*2).fill(-1);this.h=new Int32Array(cap);this.l=new Int32Array(cap);this.c=new Int32Array(cap);if(oh){this.h.set(oh.subarray(0,n));this.l.set(ol.subarray(0,n));this.c.set(oc.subarray(0,n));for(let i=0;i<n;i++){let k=this.hash(this.h[i],this.l[i]);while(this.t[k]>=0)k=k+1&cap*2-1;this.t[k]=i}}}
 hash(h,l){let x=Math.imul(h,0x9e3779b1)^Math.imul(l,0x85ebca6b);x^=x>>>15;x=Math.imul(x,0xc2b2ae35);return(x^x>>>13)&this.cap*2-1}
 find(h,l){let k=this.hash(h,l);for(;;){const i=this.t[k];if(i<0)return -1;if(this.h[i]===h&&this.l[i]===l)return i;k=k+1&this.cap*2-1}}
 add(h,l){let k=this.hash(h,l);for(;;){const i=this.t[k];if(i<0)break;if(this.h[i]===h&&this.l[i]===l){this.c[i]++;return i}k=k+1&this.cap*2-1}if(this.n===this.cap){this.grow(this.cap*2);return this.add(h,l)}const i=this.n++;this.t[k]=i;this.h[i]=h;this.l[i]=l;this.c[i]=1;return i}}

/* 塗りの数ごとに分けた辞書。数の差より近くはならないので、近い所から見て打ち切る */
class Near{constructor(){this.b=Array.from({length:65},()=>({h:new Int32Array(64),l:new Int32Array(64),i:new Int32Array(64),n:0}))}
 add(h,l,i){const b=this.b[pc(h)+pc(l)];if(b.n===b.h.length)for(const k of['h','l','i']){const a=new Int32Array(b.n*2);a.set(b[k]);b[k]=a}b.h[b.n]=h;b.l[b.n]=l;b.i[b.n++]=i}
 find(h,l,cap=65){const p=pc(h)+pc(l);let best=cap,at=-1;for(let d=0;d<best&&d<=64;d++)for(let s=d?-1:1;s<2;s+=2){const k=p+d*s;if(k<0||k>64)continue;const b=this.b[k],bh=b.h,bl=b.l,n=b.n;for(let j=0;j<n;j++){let v=bh[j]^h;v-=v>>>1&0x55555555;v=(v&0x33333333)+(v>>>2&0x33333333);v=v+(v>>>4)&0x0f0f0f0f;let w=bl[j]^l;w-=w>>>1&0x55555555;w=(w&0x33333333)+(w>>>2&0x33333333);w=w+(w>>>4)&0x0f0f0f0f;const e=Math.imul(v+w,0x01010101)>>>24;if(e<best){best=e;at=b.i[j];if(e<=d){this.d=e;return at}}}}this.d=best;return at}}

/* ---- 2 辞書 ---- 受け持ちのコマの絵柄から、最大 N 種を選ぶ。返す：dh dl 辞書、cell マスごとの元の絵柄、as 元の絵柄 → 辞書 */
function dict(C,N,say,mask){
 const K=new Count(1<<17),nc=C.length>>1,cell=new Int32Array(nc);K.add(0,0);K.add(-1,-1);K.c[0]=K.c[1]=0;for(let i=0;i<nc;i++)cell[i]=K.add(C[i*2],C[i*2+1]);const U=K.n,uh=K.h.slice(0,U),ul=K.l.slice(0,U),uc=K.c.slice(0,U);if(mask){uc.fill(0);for(let i=0;i<nc;i++)if(mask[i])uc[cell[i]]++}
 let dh,dl,as=new Int32Array(U);
 if(U<=N){dh=uh.slice();dl=ul.slice();for(let i=0;i<U;i++)as[i]=i}
 else{const ord=Array.from({length:U-2},(_,i)=>i+2).filter(i=>uc[i]>0).sort((a,b)=>uc[b]-uc[a]||a-b),pick=[0,1],nr=new Near;nr.add(0,0,0);nr.add(-1,-1,1);const used=new Uint8Array(U),nd=new Uint8Array(U).fill(65),put=i=>{used[i]=1;nr.add(uh[i],ul[i],pick.length);pick.push(i)};
  let j=0;while(j<ord.length&&pick.length<N*.6&&uc[ord[j]]>1)put(ord[j++]);const rest=ord.slice(j);
  /* 1回しか出ない物は、いまの辞書から遠い順（12、9、7…ドットちがう物）に足す */
  for(const T of[12,9,7,6,5,4,3,2,1,0]){for(const i of rest){if(pick.length>=N)break;if(used[i]||nd[i]<=T)continue;nr.find(uh[i],ul[i],nd[i]);nd[i]=Math.min(nd[i],nr.d);if(nd[i]>T)put(i)}say&&say('dict',pick.length/N);if(pick.length>=N)break}
  dh=Int32Array.from(pick,i=>uh[i]);dl=Int32Array.from(pick,i=>ul[i]);
  const assign=()=>{const q=new Near;let e=0;for(let i=0;i<dh.length;i++)q.add(dh[i],dl[i],i);for(let i=0;i<U;i++){as[i]=q.find(uh[i],ul[i]);e+=q.d*uc[i]}return e};
  let err=assign();say&&say('fit',.5);
  /* 置きかえた仲間の多数決で、代わりの絵柄をならす */
  const vote=new Int32Array(dh.length*64);for(let i=0;i<U;i++){const o=as[i]*64,c=uc[i],h=uh[i],l=ul[i];for(let b=0;b<32;b++){vote[o+b]+=h>>>31-b&1?c:-c;vote[o+32+b]+=l>>>31-b&1?c:-c}}
  const bh=dh.slice(),bl=dl.slice(),ba=as.slice();for(let i=2;i<dh.length;i++){let h=0,l=0;for(let b=0;b<32;b++){const v=vote[i*64+b],w=vote[i*64+32+b];h=h<<1|(v?+(v>0):bh[i]>>>31-b&1);l=l<<1|(w?+(w>0):bl[i]>>>31-b&1)}dh[i]=h;dl[i]=l}
  const e2=assign();if(e2>=err){dh=bh;dl=bl;as=ba}say&&say('fit',1)}
 return{dh,dl,uh,ul,cell,as,U}}

/* ---- 3 並べ方 ----
   plan：どのマスを書きかえるかを決める。書きかえないで済ませたずれ（ドット×コマ）が s をこえたら直す
   code：決めた書きかえを、いちばん短い命令の列にする（マスごとの最短の道）。hot は 64 コマごとの、1バイトで指せる 128 種 */
/* 大きくちがう所ほど、早く書きなおす */const GAIN=d=>d>6?d*d*d/36:d;
const PDIF=18;/* 色の組がちがうときの、ずれの見つもり（ドット） */
const SEG=64,NS=7,SLIP=typeof process!=="undefined"&&process.env&&+process.env.BW_SLIP||6;
/* ずれの重み：平らな所のゴミと、細い線の欠けは目立つので重く、半々の絵柄の縁は軽く */
const WT=Float64Array.from({length:65},(_,p)=>40/(Math.min(p,64-p)+12));
/* カラーのとき、並べる物は「絵柄×4＋色の組」（D.sh=2、D.q はマスごとの組）。白黒では絵柄そのもの（D.sh=0） */
/* 64 コマごとの、よく指す 128 種 */
function hots(R,nf,G){const o=[];for(const D of R){const sh=D.sh|0,cnt=new Int32Array(D.dh.length<<sh);for(let f=D.a;f<D.b;f+=SEG){const e=Math.min(D.b,f+SEG),seen=[];for(let q=f;q<e;q++)for(let i=0,k=q*NC;i<NC;i++,k++){const g=G[k];if(g>>sh>1&&(q===D.a||G[k-NC]!==g)&&!cnt[g]++)seen.push(g)}
  seen.sort((x,y)=>cnt[y]-cnt[x]||x-y);const H=[0,1<<sh];for(const g of seen){if(H.length>=128||cnt[g]<3)break;H.push(g)}for(const g of seen)cnt[g]=0;o[f]=H}}return o}
function plan(R,nf,s,HT){const G=new Int32Array(nf*NC),acc=new Float64Array(NC),slip=HT?(R[0].sh&&!s?2:SLIP):0;let bad=0,chg=0,vis=0;
 for(let r=0;r<R.length;r++){const{a,b,dh,dl,uh,ul,cell,as,q:cq}=R[r],sh=R[r].sh|0,pm=(1<<sh)-1,cur=new Int32Array(NC),hh=new Int32Array(128),hl=new Int32Array(128);let H=null,hn=0;acc.fill(0);
  for(let f=a;f<b;f++){const base=(f-a)*NC,first=r>0&&f===a;if(HT&&HT[f]){H=HT[f];hn=H.length;for(let i=0;i<hn;i++){hh[i]=dh[H[i]>>sh];hl[i]=dl[H[i]>>sh]}}
   for(let i=0;i<NC;i++){const u=cell[base+i],h=uh[u],l=ul[u],t=as[u],p=sh&&t?cq[base+i]:0,g=t<<sh|p,c=cur[i];let k=g,e=pc(dh[t]^h)+pc(dl[t]^l);if(first||c!==g){const w=sh?1.4:WT[pc(h)+pc(l)],q=first&&c>>sh>1?99:pc(dh[c>>sh]^h)+pc(dl[c>>sh]^l)+(sh&&t&&c>>sh&&(c&pm)!==p?PDIF:0);
     if(u>1&&!first&&(acc[i]+=GAIN(q-e)*w)<=s){k=c;e=q}else{acc[i]=0;if(H&&g>>sh>1&&u>1){let m=e+slip/w+.01,z=-1;for(let j=2;j<hn;j++){if(sh&&(H[j]&pm)!==p)continue;const d=pc(hh[j]^h)+pc(hl[j]^l);if(d<m){m=d;z=j}}if(z>=0&&H[z]!==g){k=H[z];e=m}}}}else acc[i]=0;
     bad+=e;vis+=e*(sh?1.4:WT[pc(h)+pc(l)]);if(k!==c||first)chg++;cur[i]=k;G[f*NC+i]=k}}}
 return{G,bad,chg,vis}}
const HB=new Float64Array(226*NS),FR=new Int8Array(226*NS);
function code(R,nf,pl,want,HT){const{G}=pl,recs=want?new Array(nf):null,ids=want?new Int32Array(nf*NC):null;let bytes=0;const T=new Int32Array(224),ST=new Uint8Array(224),JP=new Uint8Array(224);
 for(let r=0;r<R.length;r++){const D=R[r],sh=D.sh|0,ne=D.dh.length<<sh,id=new Int32Array(ne).fill(-1),tid=sh?new Int32Array(D.dh.length).fill(-1):null,tiles=[0,1],hot=new Uint8Array(ne),hi=new Int16Array(ne);id[0]=0;for(let p=0;p<1<<sh;p++)id[1<<sh|p]=1|p<<14;if(sh)tid[0]=0,tid[1]=1;let next=2,np=2,fresh=true;const alloc=g=>{if(sh){const t=g>>2;fresh=tid[t]<0;if(fresh){tid[t]=next;tiles[next++]=t}return id[g]=tid[t]|(g&3)<<14}if((next&16383)<2)next=(next&~16383)+2;id[g]=next;tiles[next]=g;return next++},P=r?R[r-1].b*NC-NC:-1;
  for(let f=D.a;f<D.b;f++){const first=r>0&&f===D.a,rec=want?[0]:null;let n=1;if(first){n++;if(want){rec[0]|=4;rec.push(r)}}
   if((f-D.a)%SEG===0){hot.fill(0);const H=HT[f];H.forEach((g,i)=>{hot[g]=1;hi[g]=i;if(id[g]<0)alloc(g)});n+=257;if(want){rec[0]|=16;rec.push({hot:H})}}
   for(let q=0;q<4;q++){const o=f*NC+q*224;/* T：番号。-1 はじめて（順にふる） */
    for(let i=0;i<224;i++){const g=G[o+i],pg=f===0?0:first?(G[P+q*224+i]>>sh<2?G[P+q*224+i]:-1):G[o+i-NC];ST[i]=pg===g?1:0;JP[i]=0;if(id[g]<0){const z=alloc(g);if(!fresh)T[i]=z;else{T[i]=-1-z;if(!sh){if(z!==np){JP[i]=1;n+=3}np=z+1}}}else T[i]=id[g]}
    /* カラー：続きの番号にならない新しい絵柄は、3つ以上つづくときだけ「頭」を書き、ほかは番号で並べる */
    if(sh)for(let i=0;i<224;){if(T[i]>=0){i++;continue}const z=-1-T[i],L=[i];let j=i+1;for(;j<224;j++)if(T[j]<0){if(-1-T[j]!==z+L.length)break;L.push(j)}if(z===np)np+=L.length;else if(L.length>2){JP[i]=1;n+=3;np=z+L.length}else for(const x of L)T[x]=-1-T[x];i=j}
    /* 種類：0 変えない 1 暗 2 明 3 新しい 4 並べる 5 続き番号 6 並べる（色の組が2か3） */
    HB.fill(1e9);HB[0]=0;let last=0;for(let i=0;i<224;i++){const g=G[o+i],t=T[i];if(!ST[i])last=i+1;let bk=0,bv=1e9;for(let k=0;k<NS;k++)if(HB[i*NS+k]<bv){bv=HB[i*NS+k];bk=k}const J=(i+1)*NS;
     const go=(k,ent,stay,ok=true)=>{const c=HB[i*NS+k]+stay;if(ok&&i&&c<=bv+ent){HB[J+k]=c;FR[J+k]=k}else{HB[J+k]=bv+ent;FR[J+k]=i?bk:-1}};
     if(t<0){go(3,1,0,!JP[i]);continue}if(ST[i])go(0,1,0);if(g===0)go(1,1,0);if(t===1)go(2,1,0);const c=hot[g]?1:2;if(c<2||t<32768)go(4,1+c,c);if(sh&&(c<2||t>32767))go(6,1+c,c);if(g>1)go(5,3,0,i>0&&T[i-1]>1&&T[i-1]===t-1)}
    let k=0,v=1e9;if(last){for(let j=0;j<NS;j++)if(HB[last*NS+j]<v){v=HB[last*NS+j];k=j}n+=v}n++;
    if(want){const W=new Uint8Array(last);for(let i=last;i>0;i--){W[i-1]=k;k=FR[i*NS+k]}
     for(let i=0;i<last;){const k=W[i];let j=i+1;const lim=k===0?64:k===6?30:32;while(j<last&&j-i<lim&&W[j]===k&&(k!==5||T[j]===T[j-1]+1)&&(k!==3||!JP[j]))j++;const m=j-i;
      if(k===0)rec.push(m-1);else if(k===1)rec.push(0x40|m-1);else if(k===2)rec.push(0x60|m-1);else if(k===3){const z=-1-T[i];if(JP[i])rec.push(0xe1,z&255,z>>8);rec.push(0x80|m-1)}
      else if(k===4||k===6){rec.push(k===4?0xa0|m-1:0xe1+m);for(let x=i;x<j;x++){const g=G[o+x];if(hot[g])rec.push(hi[g]);else rec.push(0x80|T[x]>>8,T[x]&255)}}else rec.push(0xc0|m-1,T[i]&255,T[i]>>8);i=j}
     rec.push(0xe0)}}
   if(want){const z=[];for(const x of rec)if(typeof x==='object'){for(let i=0;i<128;i++)z.push(id[x.hot[i]??0]&255);for(let i=0;i<128;i++)z.push(id[x.hot[i]??0]>>8)}else z.push(x);recs[f]=z;for(let i=0;i<NC;i++)ids[f*NC+i]=id[G[f*NC+i]];bytes+=z.length}else bytes+=n}
  D.tiles=tiles;D.used=next}
 return{bytes,recs,ids}}
const encode=(R,nf,s,want)=>{let p=plan(R,nf,s),h=hots(R,nf,p.G);p=plan(R,nf,s,h);h=hots(R,nf,p.G);return{...code(R,nf,p,want,h),G:p.G,bad:p.bad,chg:p.chg,vis:p.vis}};

/* 絵柄の数が同じくらいになるように、場面の変わり目で分ける */
function split(C,nf,k){if(k<2||nf<k*2)return[[0,nf]];const w=new Float64Array(nf+1),ch=new Float64Array(nf),S=new Count(1<<18);for(let f=0;f<nf;f++){const n0=S.n;let d=0;for(let i=f*NC*2,e=i+NC*2;i<e;i+=2){S.add(C[i],C[i+1]);if(f&&(C[i]!==C[i-NC*2]||C[i+1]!==C[i+1-NC*2]))d++}w[f+1]=w[f]+S.n-n0;ch[f]=d}
 const cut=[0];for(let j=1;j<k;j++){const t=w[nf]*j/k;let b=-1,bs=-1e9;for(let f=cut[j-1]+1;f<nf-(k-j);f++){const o=Math.abs(w[f]-t)/(w[nf]/k);if(o>.12)continue;const s=ch[f]/NC-o*3;if(s>bs){bs=s;b=f}}if(b<0){b=cut[j-1]+1;while(b<nf-(k-j)&&w[b]<t)b++}cut.push(b)}cut.push(nf);return cut.slice(0,-1).map((a,i)=>[a,cut[i+1]])}

/* ---- 4 ROM ---- */
const FIX=4;
function pack(P,E,R,o){/* P 再生プログラム、E 並べ方、o：pal [暗,明]、inv、k、audio */
 const v=[new Uint8Array(8192)];let n=0;const last=E.recs.length-1,pals=(o.pals||[]).slice().sort((a,b)=>a.f-b.f);let lastHdr=null;
 E.recs.forEach((r,f)=>{const p=pals.filter(x=>x.f===f).pop();let rec=r;if(p){const at=rec[0]&4?2:1;rec=[...r.slice(0,at),...(p.c||[p.d,p.l]),...r.slice(at)];rec[0]|=8}else rec=r.slice();if(o.inv&&o.inv[f])rec[0]|=1;if(f===last)rec[0]|=128;if(n+rec.length>8192){v[v.length-1][lastHdr]|=2;v.push(new Uint8Array(8192));n=0}lastHdr=n;v[v.length-1].set(rec,n);n+=rec.length});
 const A=[];if(o.pcm)A.push(...o.pcm.banks);else if(o.audio&&o.audio.length){let b=new Uint8Array(8192),m=0;for(const t of o.audio){if(m+t.length>8191){b[m]=0xff;A.push(b);b=new Uint8Array(8192);m=0}b.set(t,m);m+=t.length}b[m]=0xfe;A.push(b)}
 const need=v.length+A.length+FIX;let np=16;while(np<need)np*=2;if(np>128)return{over:need};
 const prg=new Uint8Array(np*8192).fill(255),un=s=>Uint8Array.from(typeof Buffer!=='undefined'?Buffer.from(s,'base64'):atob(s),c=>typeof c==='string'?c.charCodeAt(0):c);
 v.forEach((b,i)=>prg.set(b,i*8192));A.forEach((b,i)=>prg.set(b,(v.length+i)*8192));for(const b in P.banks)prg.set(un(P.banks[b]),(b-128+np)*8192);
 const at=s=>(np-1)*8192+P.sym[s]-0xe000,pal=o.pal||[0x0f,0x30];prg[at('cfg_dark')]=pal[0];prg[at('cfg_light')]=pal[1];prg[at('cfg_k')]=o.k||4;prg[at('cfg_abk')]=v.length;prg[at('cfg_aud')]=o.pcm?2:A.length?1:0;if(o.pcm){prg[at('cfg_pcc')]=o.pcm.count;prg[at('cfg_prt')]=0x80|o.pcm.rate;prg[at('cfg_plv')]=o.pcm.d0}if(o.line)prg[at('cfg_line')]=o.line;if(o.col){prg[at('cfg_col')]=1;prg[at('cfg_bt')]=prg[at('cfg_bx')]=0}
 let d=0;P.drums.forEach(([nm,lev,b64],i)=>{const b=un(b64);d=Math.ceil(d/64)*64;prg.set(b,(np-2)*8192+d);prg[at('cfg_dadr')+i]=d/64;prg[at('cfg_dlen')+i]=(b.length-1)/16;prg[at('cfg_drate')+i]=15;prg[at('cfg_dlev')+i]=lev;d+=b.length});
 let nr=1;while(nr<R.length)nr*=2;const chr=new Uint8Array(nr*262144);R.forEach((D,r)=>{const put=(id,h,l)=>{if(o.col){const p=r*262144+id*16,w=v=>(v&8?192:0)|(v&4?48:0)|(v&2?12:0)|(v&1?3:0);for(let y=0;y<8;y++){chr[p+y]=w(h>>>28-y*4&15);chr[p+8+y]=w(l>>>28-y*4&15)}return}const p=r*262144+(id&16383)*16+(id>>14)*8;for(let y=0;y<4;y++){chr[p+y]=h>>>24-y*8;chr[p+4+y]=l>>>24-y*8}};put(1,-1,-1);if(!o.col)put(16385,-1,-1);for(let id=2;id<D.used;id++){const g=D.tiles[id];if(g!==undefined&&(id&16383)>1)put(id,D.dh[g],D.dl[g])}});
 const h=new Uint8Array(16);h.set([0x4e,0x45,0x53,0x1a,np/2,chr.length/8192,0x50,0x08,0,0,7,0,0,0,0,0]);const rom=new Uint8Array(16+prg.length+chr.length);rom.set(h);rom.set(prg,16);rom.set(chr,16+prg.length);return{rom,vb:v.length,ab:A.length,np,nr}}

/* 全部。o：k 映像1コマの垂直帰線の数、pal pals audio（音符の記録）か pcm（録音。pcm.js）、N 1領域の絵柄の数、regions、job(名前,引数)→約束（別の糸で計算するとき） */
async function make(C,nf,P,o={}){const say=o.say||(()=>{}),col=o.col,MN=col?16384:PERREG,N=Math.min(o.N||MN,MN)-RES,inv=o.flip===false||col?new Uint8Array(nf):flips(C,nf);if(col)o={...o,pal:[15,48],pals:col.pals};
 const S=new Count(1<<18);for(let i=0;i<nf*NC*2;i+=2)S.add(C[i],C[i+1]);const uniq=S.n;let k=o.regions||Math.min(4,Math.max(1,Math.ceil(uniq/(N*1.02))));if(k===3&&!o.regions)k=4;const cut=split(C,nf,k);say('dict',0);
 const job=o.job||((c,n,m)=>dict(c,n,null,m)),t0=Date.now(),mk=G=>Promise.all(cut.map(async([a,b])=>{let m=null;if(G){m=new Uint8Array((b-a)*NC);for(let i=0,k=a*NC;i<m.length;i++,k++)m[i]=i<NC||G[k]!==G[k-NC]?1:0}return{a,b,...await job(C.slice(a*NC*2,b*NC*2),N,m),...(col?{sh:2,q:col.Q.subarray(a*NC,b*NC)}:{})}}));
 let R=await mk();const t1=Date.now(),spare=8192*(128-FIX)-(o.pcm?o.pcm.banks.length*8192:o.audio?o.audio.reduce((a,t)=>a+t.length,0)*1.002+8192:0),lim=Math.min(o.maxPrg||1e9,spare)*.982;
 const fit=(lo,hi)=>{let E=encode(R,nf,lo);if(E.bytes<=lim)return[lo,E];while(hi<20000&&(E=encode(R,nf,hi)).bytes>lim){lo=hi;hi*=2}while(hi-lo>Math.max(1,lo*.04)){const m=(lo+hi)/2,z=encode(R,nf,m);if(z.bytes>lim)lo=m;else{hi=m;E=z}}return[hi,E]};
 let[s,E]=fit(o.slack||0,16);say('fit',.6);if(R.some(D=>D.U>N)){R=await mk(E.G);[s,E]=fit(o.slack||0,Math.max(4,s))}
 let r;for(;;){E=encode(R,nf,s,true);r=pack(P,E,R,{...o,inv});if(r.rom||s>=20000)break;s+=1+(s>>4)}
 if(!r.rom)throw Object.assign(Error('長すぎて入りません（'+r.over+' バンク要る。128 まで）。コマ数を下げるか、短くしてください'),{en:'Too long to fit ('+r.over+' banks needed, 128 available). Lower the frame rate or shorten the clip.'});say('done',1);
 /* カラーは、点（横2ドット）の色が変わった数を数えなおす */if(col){let n=0;for(const D of R)for(let f=D.a;f<D.b;f++)for(let i=0;i<NC;i++){const u=D.cell[(f-D.a)*NC+i],g=E.G[f*NC+i],t=g>>2,h=D.uh[u],l=D.ul[u];n+=(g&3)!==col.Q[f*NC+i]&&t&&u?pc(h|l|D.dh[t]|D.dl[t]):pc(h^D.dh[t]|l^D.dl[t])}E.bad=n*2}
 return{rom:r.rom,inv,stat:{frames:nf,uniq,regions:R.length,dict:R.map(D=>D.used),slack:+s.toFixed(1),badPct:E.bad/(nf*W*H)*100,vis:E.vis/(nf*W*H)*100,video:E.bytes,chg:E.chg/nf,prgKB:r.np*8,chrKB:r.nr*256,vbanks:r.vb,abanks:r.ab,tDict:t1-t0,tAll:Date.now()-t0},/* 白黒は 0/1、カラーは NES の色番号 */view:f=>{const Q=new Uint8Array(NC),o=new Int32Array(NC*2),D=R.find(D=>f>=D.a&&f<D.b);for(let i=0;i<NC;i++){let id=E.ids[f*NC+i];if(col){Q[i]=id>>14;id&=16383}const g=id<2?id:D.tiles[id];o[i*2]=D.dh[g];o[i*2+1]=D.dl[g]}return col?API.paint(o,0,Q,0,col.pals.filter(p=>p.f<=f).pop().c):pixels(o,0)}}}
const API={guess,W,H,NC,FPS,Bin,cells,pixels,dict,encode,split,flips,pack,make,pc,Count,Near};return API});
