/* 動画の音 → ファミコンの録音の音（DPCM）。1ビットで上下2ずつ動く波を、切れ目なく流す
   1. しきい値より小さい所を無音にする（1ビットの波は止まれず、無音でも高い音が鳴る。いちばん下の端まで下ろすと、本当に止まる）
   2. 音の大きさをそろえる（小さい所は上げ、山は丸める）
   3. 出口の曲がり（DPCM は大きいほど詰まる）を、逆に曲げて打ち消す
   4. 先を見ながらビットを選ぶ。耳につきにくい高い所へ、雑音を寄せる
   5. 4096 バイトごとに切って、8KB のバンクに並べる（1つの録音は 4081 バイトまで） */
(function(root,f){if(typeof module==='object'&&module.exports)module.exports=f();else root.BWPCM=f()})(typeof self!=='undefined'?self:this,function(){
const CPU=1789773,PER=[428,380,340,320,286,254,226,214,190,160,142,128,106,84,72,54],hz=r=>CPU/PER[r],CH=4081,TICK=29780.5;
const Y=d=>d<=0?0:159.79/(22638/d+100),D=y=>y<=0?0:22638/(159.79/y-100),MID=Y(127)/2,D0=Math.round(D(MID));
/* 標本の速さを変える（窓つき sinc） */
function resample(x,sr,to,n){const r=sr/to,c=Math.min(1,1/r)*.94,K=Math.ceil(12/c),N=n??Math.floor(x.length/r),o=new Float32Array(N),P=256,tb=new Float32Array((P+1)*(2*K));
 for(let p=0;p<=P;p++){let s=0;for(let k=0;k<2*K;k++){const t=k-K+1-p/P,w=Math.abs(t)<K?.42+.5*Math.cos(Math.PI*t/K)+.08*Math.cos(2*Math.PI*t/K):0,v=w*(t===0?c:Math.sin(Math.PI*c*t)/(Math.PI*t));tb[p*2*K+k]=v;s+=v}for(let k=0;k<2*K;k++)tb[p*2*K+k]/=s}
 for(let i=0;i<N;i++){const t=i*r,b=Math.floor(t),q=Math.round((t-b)*P)*2*K;let s=0;for(let k=0,j=b-K+1;k<2*K;k++,j++)if(j>=0&&j<x.length)s+=x[j]*tb[q+k];o[i]=s}return o}
/* 無音にする所を探す。thr：全体の大きさ（静かな所を除いた平均）から何 dB 下までを音とみなすか。x は書きかえる（無音の所は 0）。
   返す：波の高さの倍率 s（0 で端に止まる）、無音の並び、測った大きさ */
const GATE=-32,RAMP=.05;
function gate(x,sr,thr){const N=x.length,B=Math.max(1,Math.round(sr*.01)),n=Math.ceil(N/B),e=new Float64Array(n),a=1-Math.exp(-2*Math.PI*120/sr);let l=0;/* ぶーんという低い音に引かれないよう、低い所を弱めて測る */for(let b=0;b<n;b++){let s=0,c=0;for(let i=b*B;i<Math.min(N,b*B+B);i++){l+=a*(x[i]-l);const v=x[i]-l;s+=v*v;c++}e[b]=s/c}
 let ref=0;for(let k=0,lo=1e-9;k<3;k++){let s=0,c=0;for(const v of e)if(v>lo){s+=v;c++}if(!c)return null;ref=s/c;lo=Math.max(1e-9,ref*.1)}
 const hi=ref*10**(thr/10),lo=hi*.4,op=new Uint8Array(n);let on=0,hold=0;for(let b=0;b<n;b++){let s=0,c=0;for(let j=Math.max(0,b-2);j<=Math.min(n-1,b+2);j++){s+=e[j];c++}s/=c;if(s>hi)on=1;else if(s<lo)on=0;if(on)hold=10;else if(hold)hold--;if(on||hold)op[b]=1}
 for(let b=0;b+2<n;b++)if(op[b+2]&&!op[b])op[b]=1;
 const s=new Float32Array(N).fill(1),q=[],F=Math.round(sr*.04),U=Math.round(sr*.008),R=Math.round(sr*RAMP),co=t=>.5-.5*Math.cos(Math.PI*t);for(let b=0;b<n;b++)if(!op[b]){let c=b;while(c<n&&!op[c])c++;const A=b*B,Z=Math.min(N,c*B),head=!b,tail=c>=n;b=c;
  for(let i=A;i<Z;i++)x[i]*=Math.max(head?0:1-(i-A)/F,tail?0:1-(Z-i)/U,0);q.push([A,Z]);
  /* 端まで下ろすのは、往復できる長さのあるときだけ。ゆっくり動かして、ぼこっと言わせない */
  const r0=head?0:R,r1=tail?0:R;if(Z-A<r0+r1+sr*.03)continue;for(let i=A;i<Z;i++)s[i]=Math.max(i-A<r0?co(1-(i-A)/r0):0,Z-i<r1?co(1-(Z-i)/r1):0)}
 return{s,q,ref:Math.sqrt(ref)}}
/* 大きさをそろえる。0.4 秒の窓で測り、上げるのは4倍まで。無音のしきい値に近い所は上げない */
function level(x,sr,thr=-99){const o=new Float32Array(x.length),a=1-Math.exp(-2*Math.PI*45/sr);let l=0;for(let i=0;i<x.length;i++){l+=a*(x[i]-l);o[i]=x[i]-l}
 const B=Math.max(1,Math.round(sr*.05)),n=Math.ceil(o.length/B),e=new Float64Array(n);let tot=0,cnt=0;for(let b=0;b<n;b++){let s=0,c=0;for(let i=b*B;i<Math.min(o.length,b*B+B);i++){s+=o[i]*o[i];c++}e[b]=s/c;if(e[b]>1e-7){tot+=e[b];cnt++}}
 if(!cnt)return null;const rms=Math.sqrt(tot/cnt),g=new Float64Array(n);for(let b=0;b<n;b++){let s=0,c=0;for(let j=Math.max(0,b-4);j<=Math.min(n-1,b+4);j++){s+=e[j];c++}const r=Math.sqrt(s/c)/rms;const w=Math.max(0,Math.min(1,(20*Math.log10(r+1e-9)-thr)/12));g[b]=r<.02?1:Math.min(4,Math.max(.6,Math.pow(r,-.6*(r<1?w:1))))}
 for(let i=0;i<o.length;i++){const p=Math.max(0,i/B-.5),b=Math.min(n-1,Math.floor(p)),q=Math.min(n-1,b+1),f=p-b;o[i]*=(g[b]*(1-f)+g[q]*Math.min(1,f))/rms}return o}
/* 1ビットに直す。M 本の道を同時に進め、低い音に寄せて測ったずれ（2段のならし）が一番小さい道を残す */
function bits(t,M,sr,d0=D0){const n=t.length,out=new Uint8Array(n),k=1-Math.exp(-2*Math.PI*4200/sr),S=32,W=2*M;let L=new Int16Array(W),A=new Float64Array(W),B=new Float64Array(W),C=new Float64Array(W),H=new Uint32Array(W),m=1,L2=new Int16Array(W),A2=new Float64Array(W),B2=new Float64Array(W),C2=new Float64Array(W),H2=new Uint32Array(W);L[0]=d0;let sum=0;const ix=new Int32Array(W);
 for(let i=0;i<n;i++){const x=t[i];let w=0;for(let j=0;j<m;j++)for(let b=0;b<2;b++){let l=L[j];if(b){if(l<=125)l+=2}else if(l>=2)l-=2;const e=l-x,a=A[j]+k*(e-A[j]),c=B[j]+k*(a-B[j]);let q=-1;for(let z=0;z<w;z++)if(L2[z]===l&&Math.abs(B2[z]-c)<.02&&Math.abs(A2[z]-a)<.05){q=z;break}const cost=C[j]+c*c+e*e*.004;if(q>=0){if(C2[q]<=cost)continue}else q=w++;L2[q]=l;A2[q]=a;B2[q]=c;C2[q]=cost;H2[q]=(H[j]<<1|b)>>>0}
  if(w>M){/* いい物から M 本 */for(let z=0;z<w;z++)ix[z]=z;for(let z=0;z<M;z++){let b=z;for(let y=z+1;y<w;y++)if(C2[ix[y]]<C2[ix[b]])b=y;const v=ix[z];ix[z]=ix[b];ix[b]=v}for(let z=0;z<M;z++){const y=ix[z];L[z]=L2[y];A[z]=A2[y];B[z]=B2[y];C[z]=C2[y];H[z]=H2[y]}m=M}
  else{for(let z=0;z<w;z++){L[z]=L2[z];A[z]=A2[z];B[z]=B2[z];C[z]=C2[z];H[z]=H2[z]}m=w}
  let b=0;for(let z=1;z<m;z++)if(C[z]<C[b])b=z;if(i>=S-1){const bit=H[b]>>>S-1&1;out[i-S+1]=bit;/* 出したビットとちがう道は捨てる */let y=0;for(let z=0;z<m;z++)if((H[z]>>>S-1&1)===bit){L[y]=L[z];A[y]=A[z];B[y]=B[z];C[y]=C[z];H[y]=H[z];y++}m=y;b=0;for(let z=1;z<m;z++)if(C[z]<C[b])b=z}
  if((i&1023)===1023){const c0=C[b];sum+=c0;for(let z=0;z<m;z++)C[z]-=c0}
  if(i===n-1){sum+=C[b];for(let z=0;z<Math.min(S-1,n);z++)out[n-1-z]=H[b]>>>z&1}}
 return{out,err:sum/n}}
const target=(x,g,s,lo=0)=>{const t=new Float32Array(x.length);for(let i=0;i<x.length;i++){let v=x[i]*g;v=Math.tanh(v*.9)/.9;v=v>1?1:v<-1?-1:v;t[i]=Math.max(lo,D(s?s[i]*(MID+v*(MID-.004)):MID+v*(MID-.004)))}return t};
/* 大きさを、途中の数か所で試して選ぶ。いちばんきれいな物から 2dB 以内で、いちばん大きい物 */
function loud(x,sr){const n=Math.min(x.length,Math.floor(sr*.8)),at=[.12,.35,.6,.85].map(p=>Math.max(0,Math.floor((x.length-n)*p)));const R=[];for(const g of[.06,.08,.1,.13,.17,.22,.3]){let s=0;for(const a of at){const t=target(x.subarray(a,a+n),g),r=bits(t,4,sr);const k=1-Math.exp(-2*Math.PI*4200/sr);let p=0,u=0,v=0;for(let i=0;i<n;i++){u+=k*(t[i]-D0-u);v+=k*(u-v);p+=v*v}s+=Math.log10((p/n+.05)/(r.err+.01))*10}R.push({g,snr:s/at.length})}const top=Math.max(...R.map(q=>q.snr));return R.filter(q=>q.snr>=top-2).pop()}
/* 音の ROM に使えるバンクの数から、入る中で一番細かい速さを選ぶ */
const banks=(sec,r)=>Math.ceil(Math.ceil(sec*hz(r)/8/CH)/2);
/* 長くて入らないときは、もっと粗くしてでも、hard バンクまで使う */const pick=(sec,max,hard=0)=>{for(const r of[15,14,13,12,11,10])if(banks(sec,r)<=max)return r;for(const r of[10,9,8])if(banks(sec,r)<=hard)return r;return -1};
/* 音に使うバンクの数の上限から選ぶ。m3：MMC3。free：映像の大きさが分かったあとの、空き（バンク） */
const auto=(sec,m3,free=0)=>{const lim=m3?[27,40,48]:[55,90,110],r=pick(sec,lim[0],lim[1]);return Math.max(r,free>0?pick(sec,Math.min(free,lim[2])):-1)};
/* x：-1〜1 の1本の音、sr：その速さ、sec：長さ、rate：10〜15、thr：無音にする境目（dB。-60 くらいから -14 くらい。0 なら、もともと音のない所だけ）。返す：バンクの並びと数字 */
function make(x,sr,sec,rate,say,thr=GATE){if(!thr)thr=-75;const to=hz(rate),n=Math.ceil(sec*to/8/CH)*CH*8;const w=resample(x,sr,to,Math.min(n,Math.floor(x.length/sr*to))),f=Math.min(w.length,to*.01|0);let m=0;for(let i=0;i<w.length;i++)m+=w[i];m/=w.length||1;for(let i=0;i<w.length;i++)w[i]-=m;for(let i=0;i<f;i++){w[i]*=i/f;w[w.length-1-i]*=i/f}
 let z=new Float32Array(n);z.set(w);const G=gate(z,to,thr);if(!G)return null;z=level(z,to,thr);if(!z)return null;
 /* 低い音を抜いたときの尾が、無音の所に残らないようにする */for(let i=0;i<n;i++)if(!G.s[i])z[i]=0;
 /* 大きさは、音のある所だけをつないで決める */let c=0;const v=new Float32Array(n);{let p=0;for(const[a,b]of[...G.q,[n,n]]){v.set(z.subarray(p,a),c);c+=a-p;p=b}}
 const{g,snr}=loud(v.subarray(0,c),to);if(say)say(.2);/* 無音で始まるときは、はじめから下の端に置く（再生プログラムの決まりで 1） */const d0=G.s[0]?D0:1,r=bits(target(z,g,G.s,d0&1),12,to,d0),cn=n/8/CH,out=[];for(let c=0;c<cn;c++){if(!(c&1))out.push(new Uint8Array(8192).fill(0x55));const b=out[c>>1],o=(c&1)*4096;for(let i=0;i<CH;i++){let v=0;for(let j=0;j<8;j++)v|=r.out[(c*CH+i)*8+j]<<j;b[o+i]=v}}
 const end=Math.min(n,sec*to);return{banks:out,count:cn,rate,d0,quiet:G.q.reduce((q,[a,b])=>q+Math.max(0,Math.min(b,end)-a),0)/to,hz:to,gain:g,snr:+snr.toFixed(1),bytes:cn*4096}}
return{make,pick,auto,banks,hz,resample,gate,level,bits,target,GATE,D0,Y,CH,TICK}});
