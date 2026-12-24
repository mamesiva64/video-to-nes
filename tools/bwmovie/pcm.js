/* 動画の音 → ファミコンの録音の音（DPCM）。1ビットで上下2ずつ動く波を、切れ目なく流す
   1. 音の大きさをそろえる（小さい所は上げ、山は丸める）
   2. 出口の曲がり（DPCM は大きいほど詰まる）を、逆に曲げて打ち消す
   3. 先を見ながらビットを選ぶ。耳につきにくい高い所へ、雑音を寄せる
   4. 4096 バイトごとに切って、8KB のバンクに並べる（1つの録音は 4081 バイトまで） */
(function(root,f){if(typeof module==='object'&&module.exports)module.exports=f();else root.BWPCM=f()})(typeof self!=='undefined'?self:this,function(){
const CPU=1789773,PER=[428,380,340,320,286,254,226,214,190,160,142,128,106,84,72,54],hz=r=>CPU/PER[r],CH=4081,TICK=29780.5;
const Y=d=>d<=0?0:159.79/(22638/d+100),D=y=>y<=0?0:22638/(159.79/y-100),MID=Y(127)/2,D0=Math.round(D(MID));
/* 標本の速さを変える（窓つき sinc） */
function resample(x,sr,to,n){const r=sr/to,c=Math.min(1,1/r)*.94,K=Math.ceil(12/c),N=n??Math.floor(x.length/r),o=new Float32Array(N),P=256,tb=new Float32Array((P+1)*(2*K));
 for(let p=0;p<=P;p++){let s=0;for(let k=0;k<2*K;k++){const t=k-K+1-p/P,w=Math.abs(t)<K?.42+.5*Math.cos(Math.PI*t/K)+.08*Math.cos(2*Math.PI*t/K):0,v=w*(t===0?c:Math.sin(Math.PI*c*t)/(Math.PI*t));tb[p*2*K+k]=v;s+=v}for(let k=0;k<2*K;k++)tb[p*2*K+k]/=s}
 for(let i=0;i<N;i++){const t=i*r,b=Math.floor(t),q=Math.round((t-b)*P)*2*K;let s=0;for(let k=0,j=b-K+1;k<2*K;k++,j++)if(j>=0&&j<x.length)s+=x[j]*tb[q+k];o[i]=s}return o}
/* 大きさをそろえる。0.4 秒の窓で測り、上げるのは4倍まで。音のない所は上げない */
function level(x,sr){const o=new Float32Array(x.length),a=1-Math.exp(-2*Math.PI*45/sr);let l=0;for(let i=0;i<x.length;i++){l+=a*(x[i]-l);o[i]=x[i]-l}
 const B=Math.max(1,Math.round(sr*.05)),n=Math.ceil(o.length/B),e=new Float64Array(n);let tot=0,cnt=0;for(let b=0;b<n;b++){let s=0,c=0;for(let i=b*B;i<Math.min(o.length,b*B+B);i++){s+=o[i]*o[i];c++}e[b]=s/c;if(e[b]>1e-7){tot+=e[b];cnt++}}
 if(!cnt)return null;const rms=Math.sqrt(tot/cnt),g=new Float64Array(n);for(let b=0;b<n;b++){let s=0,c=0;for(let j=Math.max(0,b-4);j<=Math.min(n-1,b+4);j++){s+=e[j];c++}const r=Math.sqrt(s/c)/rms;g[b]=r<.02?1:Math.min(4,Math.max(.6,Math.pow(r,-.6)))}
 for(let i=0;i<o.length;i++){const p=Math.max(0,i/B-.5),b=Math.min(n-1,Math.floor(p)),q=Math.min(n-1,b+1),f=p-b;o[i]*=(g[b]*(1-f)+g[q]*Math.min(1,f))/rms}return o}
/* 1ビットに直す。M 本の道を同時に進め、低い音に寄せて測ったずれ（2段のならし）が一番小さい道を残す */
function bits(t,M,sr){const n=t.length,out=new Uint8Array(n),k=1-Math.exp(-2*Math.PI*4200/sr),S=32,W=2*M;let L=new Int16Array(W),A=new Float64Array(W),B=new Float64Array(W),C=new Float64Array(W),H=new Uint32Array(W),m=1,L2=new Int16Array(W),A2=new Float64Array(W),B2=new Float64Array(W),C2=new Float64Array(W),H2=new Uint32Array(W);L[0]=D0;let sum=0;const ix=new Int32Array(W);
 for(let i=0;i<n;i++){const x=t[i];let w=0;for(let j=0;j<m;j++)for(let b=0;b<2;b++){let l=L[j];if(b){if(l<=125)l+=2}else if(l>=2)l-=2;const e=l-x,a=A[j]+k*(e-A[j]),c=B[j]+k*(a-B[j]);let q=-1;for(let z=0;z<w;z++)if(L2[z]===l&&Math.abs(B2[z]-c)<.02&&Math.abs(A2[z]-a)<.05){q=z;break}const cost=C[j]+c*c+e*e*.004;if(q>=0){if(C2[q]<=cost)continue}else q=w++;L2[q]=l;A2[q]=a;B2[q]=c;C2[q]=cost;H2[q]=(H[j]<<1|b)>>>0}
  if(w>M){/* いい物から M 本 */for(let z=0;z<w;z++)ix[z]=z;for(let z=0;z<M;z++){let b=z;for(let y=z+1;y<w;y++)if(C2[ix[y]]<C2[ix[b]])b=y;const v=ix[z];ix[z]=ix[b];ix[b]=v}for(let z=0;z<M;z++){const y=ix[z];L[z]=L2[y];A[z]=A2[y];B[z]=B2[y];C[z]=C2[y];H[z]=H2[y]}m=M}
  else{for(let z=0;z<w;z++){L[z]=L2[z];A[z]=A2[z];B[z]=B2[z];C[z]=C2[z];H[z]=H2[z]}m=w}
  let b=0;for(let z=1;z<m;z++)if(C[z]<C[b])b=z;if(i>=S-1){const bit=H[b]>>>S-1&1;out[i-S+1]=bit;/* 出したビットとちがう道は捨てる */let y=0;for(let z=0;z<m;z++)if((H[z]>>>S-1&1)===bit){L[y]=L[z];A[y]=A[z];B[y]=B[z];C[y]=C[z];H[y]=H[z];y++}m=y;b=0;for(let z=1;z<m;z++)if(C[z]<C[b])b=z}
  if((i&1023)===1023){const c0=C[b];sum+=c0;for(let z=0;z<m;z++)C[z]-=c0}
  if(i===n-1){sum+=C[b];for(let z=0;z<Math.min(S-1,n);z++)out[n-1-z]=H[b]>>>z&1}}
 return{out,err:sum/n}}
const target=(x,g)=>{const t=new Float32Array(x.length);for(let i=0;i<x.length;i++){let v=x[i]*g;v=Math.tanh(v*.9)/.9;v=v>1?1:v<-1?-1:v;t[i]=D(MID+v*(MID-.004))}return t};
/* 大きさを、途中の数か所で試して選ぶ。いちばんきれいな物から 2dB 以内で、いちばん大きい物 */
function loud(x,sr){const n=Math.min(x.length,Math.floor(sr*.8)),at=[.12,.35,.6,.85].map(p=>Math.max(0,Math.floor((x.length-n)*p)));const R=[];for(const g of[.06,.08,.1,.13,.17,.22,.3]){let s=0;for(const a of at){const t=target(x.subarray(a,a+n),g),r=bits(t,4,sr);const k=1-Math.exp(-2*Math.PI*4200/sr);let p=0,u=0,v=0;for(let i=0;i<n;i++){u+=k*(t[i]-D0-u);v+=k*(u-v);p+=v*v}s+=Math.log10((p/n+.05)/(r.err+.01))*10}R.push({g,snr:s/at.length})}const top=Math.max(...R.map(q=>q.snr));return R.filter(q=>q.snr>=top-2).pop()}
/* 音の ROM に使えるバンクの数から、入る中で一番細かい速さを選ぶ */
const banks=(sec,r)=>Math.ceil(Math.ceil(sec*hz(r)/8/CH)/2);
const pick=(sec,max)=>{for(const r of[15,14,13,12,11,10])if(banks(sec,r)<=max)return r;return -1};
/* x：-1〜1 の1本の音、sr：その速さ、sec：長さ、rate：10〜15。返す：バンクの並びと数字 */
function make(x,sr,sec,rate,say){const to=hz(rate),n=Math.ceil(sec*to/8/CH)*CH*8;let y=resample(x,sr,to,Math.min(n,Math.floor(x.length/sr*to)));y=level(y,to);if(!y)return null;const f=Math.min(y.length,to*.01|0);for(let i=0;i<f;i++){y[i]*=i/f;y[y.length-1-i]*=i/f}
 const z=new Float32Array(n);z.set(y);const{g,snr}=loud(y,to);if(say)say(.2);const r=bits(target(z,g),12,to),cn=n/8/CH,out=[];for(let c=0;c<cn;c++){if(!(c&1))out.push(new Uint8Array(8192).fill(0x55));const b=out[c>>1],o=(c&1)*4096;for(let i=0;i<CH;i++){let v=0;for(let j=0;j<8;j++)v|=r.out[(c*CH+i)*8+j]<<j;b[o+i]=v}}
 return{banks:out,count:cn,rate,d0:D0,hz:to,gain:g,snr:+snr.toFixed(1),bytes:cn*4096}}
return{make,pick,banks,hz,resample,level,bits,target,D0,Y,CH,TICK}});
