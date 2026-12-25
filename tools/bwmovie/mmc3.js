/* MMC3 むけ（実験版）。白黒にした映像 → MMC3 の ROM。core.js のあとに読む
   画面を横長の4つの帯に分け、光線が帯の境目に来るたびに絵柄の組（256 種）を差しかえる。
   絵柄 ROM 256KB は 4KB が 64 枚。1枚に2色の絵柄を2枚重ねて入れ、色の並べ方でどちらを見せるか選ぶので、組は 128 まで
   1. sets   帯ごとに時間を区切る。となりどうしで似た所から順にまとめ、全体で 128 組にする
   2. order  前の組にもある絵柄は、同じ番号に置く（組が変わっても書きなおさずにすむ）
   3. plan code pack  core.js と同じ考えで、前のコマと変わった所だけを書く */
(function(root,f){if(typeof module==='object'&&module.exports)module.exports=f(require('./core.js'));else f(root.BW)})(typeof self!=='undefined'?self:this,function(BW){
const{W,H,NC,pc,Count,dict,pixels}=BW,ROW=[0,7,13,21,28],ST=4,SETS=128,FIX=3,MAXB=64;
/* ---- 1 組を決める ---- */
function sets(C,nf,max){const K=new Count(1<<17);K.add(0,0);K.add(-1,-1);const cell=new Int32Array(nf*NC);for(let i=0;i<cell.length;i++)cell[i]=K.add(C[i*2],C[i*2+1]);
 const L=[];let n=0;const cost=(m)=>{/* 256 種に入りきらない分の、画面に出る量 */const c=m.c;if(c.length<=SETS*2-2)return 0;const s=Float64Array.from(c).sort();let e=0;for(let i=0;i<s.length-254;i++)e+=s[i];return e};
 const merge=(a,b)=>{const u=new Int32Array(a.u.length+b.u.length),c=new Int32Array(u.length);let i=0,j=0,k=0;while(i<a.u.length||j<b.u.length){const x=i<a.u.length?a.u[i]:1e9,y=j<b.u.length?b.u[j]:1e9;if(x<=y){u[k]=x;c[k]=a.c[i++];if(x===y)c[k]+=b.c[j++]}else{u[k]=y;c[k]=b.c[j++]}k++}const m={a:a.a,b:b.b,u:u.slice(0,k),c:c.slice(0,k)};m.e=cost(m);return m};
 for(let p=0;p<ST;p++){const o=ROW[p]*32,z=ROW[p+1]*32,S=[];let a=0;for(let f=1;f<=nf;f++){let cut=f===nf||f-a>=4;if(!cut){let d=0;for(let i=o;i<z;i++)if(cell[f*NC+i]!==cell[(f-1)*NC+i])d++;cut=d>(z-o)*.45}if(!cut)continue;
   const m=new Map();for(let q=a;q<f;q++)for(let i=o;i<z;i++){const u=cell[q*NC+i];if(u>1)m.set(u,(m.get(u)||0)+1)}const u=Int32Array.from(m.keys()).sort(),s={a,b:f,u,c:Int32Array.from(u,x=>m.get(x))};s.e=cost(s);S.push(s);a=f}L.push(S);n+=S.length}
 /* となりとまとめたときに増えるずれが、いちばん小さい所から */
 const G=L.map(S=>S.slice(0,-1).map((s,i)=>{const m=merge(s,S[i+1]);m.d=m.e-s.e-S[i+1].e;return m}));
 for(;;){let bp=-1,bi=0,bd=1e18;for(let p=0;p<ST;p++){const g=G[p];for(let i=0;i<g.length;i++){const d=g[i].d+(g[i].b-g[i].a)*1e-3;if(d<bd){bd=d;bp=p;bi=i}}}if(bp<0||n<=max&&bd>=1)break;const S=L[bp],g=G[bp],m=g[bi];S.splice(bi,2,m);g.splice(bi,1);n--;for(const i of[bi-1,bi])if(i>=0&&i<g.length){const x=merge(S[i],S[i+1]);x.d=x.e-S[i].e-S[i+1].e;g[i]=x}}
 return{L,n,uniq:K.n}}
/* 1つの組の絵柄を選ぶ。mask は書きかえるマスだけを数えるとき */
function fill(C,p,s,G){const o=ROW[p]*32,w=ROW[p+1]*32-o,c=new Int32Array((s.b-s.a)*w*2);let m=G?new Uint8Array((s.b-s.a)*w):null;for(let f=s.a;f<s.b;f++){const k=(f-s.a)*w;c.set(C.subarray((f*NC+o)*2,(f*NC+o+w)*2),k*2);if(m)for(let i=0;i<w;i++)m[k+i]=f===s.a||G[f*NC+o+i]!==G[(f-1)*NC+o+i]?1:0}return{a:s.a,b:s.b,p,w,o,...dict(c,256,null,m)}}
/* ---- 2 番号 ---- 前の組と、近い絵柄どうしを同じ番号に。残りは、はじめて出る順 */
function order(D,Q){const n=D.dh.length,ix=new Int32Array(n).fill(-1),used=new Uint8Array(256);ix[0]=0;ix[1]=1;used[0]=used[1]=1;if(Q){const P=[];for(let g=2;g<n;g++)for(let i=2;i<256;i++)if(Q.has[i]){const d=pc(D.dh[g]^Q.sh[i])+pc(D.dl[g]^Q.sl[i]);if(d<=10)P.push(d*65536+g*256+i)}P.sort((a,b)=>a-b);for(const v of P){const g=v>>8&255,i=v&255;if(ix[g]<0&&!used[i]){ix[g]=i;used[i]=1}}}
 let z=2;for(let i=0;i<D.cell.length;i++){const g=D.as[D.cell[i]];if(ix[g]<0){while(used[z])z++;ix[g]=z;used[z]=1}}for(let g=0;g<n;g++)if(ix[g]<0){while(used[z])z++;ix[g]=z;used[z]=1}
 D.sh=new Int32Array(256);D.sl=new Int32Array(256);D.has=new Uint8Array(256);for(let g=0;g<n;g++){D.sh[ix[g]]=D.dh[g];D.sl[ix[g]]=D.dl[g];D.has[ix[g]]=1}D.ix=ix}
/* ---- 3 どのマスを書きかえるか ---- */
const WT=Float64Array.from({length:65},(_,p)=>40/(Math.min(p,64-p)+12));
function plan(R,nf,s){const G=new Uint8Array(nf*NC),cur=new Uint8Array(NC),acc=new Float64Array(NC);let bad=0,chg=0,vis=0;for(const S of R)for(const D of S){const{o,w,sh,sl,uh,ul,cell,as,ix}=D;for(let f=D.a;f<D.b;f++){const b=(f-D.a)*w,at=f*NC+o;for(let i=0;i<w;i++){const u=cell[b+i],h=uh[u],l=ul[u],g=ix[as[u]],c=cur[o+i];let k=g,e=pc(sh[g]^h)+pc(sl[g]^l);if(c!==g){const q=pc(sh[c]^h)+pc(sl[c]^l),z=WT[pc(h)+pc(l)];if(q<=e||u>1&&(acc[o+i]+=(q-e>6?(q-e)**3/36:q-e)*z)<=s){k=c;e=q}else acc[o+i]=0}else acc[o+i]=0;bad+=e;vis+=e*WT[pc(h)+pc(l)];if(k!==c)chg++;cur[o+i]=k;G[at+i]=k}}}return{G,bad,chg,vis}}
/* 1コマ＝232 232 232 200 マス。00 変えない 010 暗 011 明 100 同じ番号をくり返す 101 番号を並べる 110 続き番号 $E0 終わり */
const CH=232,HB=new Float64Array((CH+1)*6),FR=new Int8Array((CH+1)*6);
function code(R,nf,G,want){let bytes=0;const recs=want?[]:null,sw=new Map();R.forEach((S,p)=>S.forEach(D=>{if(!sw.has(D.a))sw.set(D.a,[]);sw.get(D.a).push([p,D])}));const now=[0,0,0,0];
 for(let f=0;f<nf;f++){let n=1;const rec=want?[0]:null,q=sw.get(f);if(q){for(const[p,D]of q)now[p]=D.id;n+=4;if(want){rec[0]|=4;rec.push(...now)}}
  for(let c=0;c<4;c++){const o=f*NC+c*CH,cn=Math.min(CH,NC-c*CH);HB.fill(1e9);HB[0]=0;let last=0;for(let i=0;i<cn;i++){const g=G[o+i],same=(f?G[o+i-NC]:0)===g;if(!same)last=i+1;let bk=0,bv=1e9;for(let k=0;k<6;k++)if(HB[i*6+k]<bv){bv=HB[i*6+k];bk=k}const J=(i+1)*6,go=(k,ent,stay,ok)=>{const c=HB[i*6+k]+stay;if(ok&&i&&c<=bv+ent){HB[J+k]=c;FR[J+k]=k}else{HB[J+k]=bv+ent;FR[J+k]=i?bk:-1}},pv=i?G[o+i-1]:-1;
    if(same)go(0,1,0,true);if(g===0)go(1,1,0,true);if(g===1)go(2,1,0,true);go(3,2,0,pv===g);go(4,2,1,true);go(5,2,0,pv===g-1)}
   let k=0,v=1e9;if(last){for(let j=0;j<6;j++)if(HB[last*6+j]<v){v=HB[last*6+j];k=j}n+=v}n++;
   if(want){const K=new Uint8Array(last);for(let i=last;i>0;i--){K[i-1]=k;k=FR[i*6+k]}for(let i=0;i<last;){const k=K[i],lim=k?32:64;let j=i+1;while(j<last&&j-i<lim&&K[j]===k&&(k!==3||G[o+j]===G[o+i])&&(k!==5||G[o+j]===G[o+j-1]+1))j++;const m=j-i-1;if(k===0)rec.push(m);else if(k===1)rec.push(0x40|m);else if(k===2)rec.push(0x60|m);else if(k===3)rec.push(0x80|m,G[o+i]);else if(k===4){rec.push(0xa0|m);for(let x=i;x<j;x++)rec.push(G[o+x])}else rec.push(0xc0|m,G[o+i]);i=j}rec.push(0xe0)}}
  if(want){recs.push(rec);bytes+=rec.length}else bytes+=n}
 return{bytes,recs}}
/* ---- 4 ROM ---- バンク：映像、音、（太鼓）、写す命令、再生プログラム */
function pack(P,recs,R,nset,o){const v=[new Uint8Array(8192)];let n=0,hd=0;const pals=(o.pals||[]).slice().sort((a,b)=>a.f-b.f);recs.forEach((r,f)=>{const p=pals.filter(x=>x.f===f).pop();let rec=r.slice();if(p){const at=rec[0]&4?5:1;rec.splice(at,0,p.d,p.l);rec[0]|=8}if(f===recs.length-1)rec[0]|=128;if(n+rec.length>8192){v[v.length-1][hd]|=2;v.push(new Uint8Array(8192));n=0}hd=n;v[v.length-1].set(rec,n);n+=rec.length});
 const A=[];if(o.pcm)A.push(...o.pcm.banks);else if(o.audio&&o.audio.length){let b=new Uint8Array(8192),m=0;for(const t of o.audio){if(m+t.length>8191){b[m]=0xff;A.push(b);b=new Uint8Array(8192);m=0}b.set(t,m);m+=t.length}b[m]=0xfe;A.push(b)}
 const need=v.length+A.length+FIX;let np=4;while(np<need)np*=2;if(np>MAXB)return{over:need};const prg=new Uint8Array(np*8192).fill(255),un=s=>Uint8Array.from(typeof Buffer!=='undefined'?Buffer.from(s,'base64'):atob(s),c=>typeof c==='string'?c.charCodeAt(0):c);v.forEach((b,i)=>prg.set(b,i*8192));A.forEach((b,i)=>prg.set(b,(v.length+i)*8192));for(const b in P.banks)prg.set(un(P.banks[b]),(b-64+np)*8192);
 const at=s=>(np-1)*8192+P.sym[s]-0xe000,pal=o.pal||[15,48];prg[at('cfg_dark')]=pal[0];prg[at('cfg_light')]=pal[1];prg[at('cfg_k')]=o.k||4;prg[at('cfg_abk')]=v.length;prg[at('cfg_dbk')]=np-3;prg[at('cfg_aud')]=o.pcm?2:A.length?1:0;if(o.pcm){prg[at('cfg_pcc')]=o.pcm.count;prg[at('cfg_prt')]=0x80|o.pcm.rate;prg[at('cfg_plv')]=o.pcm.d0}
 let d=0;P.drums.forEach(([nm,lev,b64],i)=>{const b=un(b64);d=Math.ceil(d/64)*64;prg.set(b,(np-3)*8192+d);prg[at('cfg_dadr')+i]=d/64;prg[at('cfg_dlen')+i]=(b.length-1)/16;prg[at('cfg_drate')+i]=15;prg[at('cfg_dlev')+i]=lev;d+=b.length});
 let cs=32768;while(cs<nset*2048)cs*=2;const chr=new Uint8Array(cs);for(const S of R)for(const D of S){const b=(D.id>>1)*4096+(D.id&1)*8;for(let i=0;i<256;i++)for(let y=0;y<4;y++){chr[b+i*16+y]=D.sh[i]>>>24-y*8;chr[b+i*16+4+y]=D.sl[i]>>>24-y*8}}
 const h=new Uint8Array(16);h.set([0x4e,0x45,0x53,0x1a,np/2,cs/8192,0x41,0x08]);const rom=new Uint8Array(16+prg.length+cs);rom.set(h);rom.set(prg,16);rom.set(chr,16+prg.length);return{rom,vb:v.length,ab:A.length,np,cs}}
/* 全部。o は core.js の make と同じ（regions N flip は使わない） */
async function make(C,nf,P,o={}){const say=o.say||(()=>{}),t0=Date.now();say('dict',0);const{L,n,uniq}=sets(C,nf,Math.min(o.sets||SETS,SETS));let z=0;const build=G=>{z=0;return L.map((S,p)=>{let Q=null;return S.map(s=>{const D=fill(C,p,s,G);order(D,Q);D.id=z++;Q=D;return D})})};let R=build();
 const ab=o.pcm?o.pcm.banks.length:o.audio?Math.ceil(o.audio.reduce((a,t)=>a+t.length,0)/8000)+1:0,lim=Math.min(o.maxPrg||1e9,8192*(MAXB-FIX-ab))*.982,enc=s=>{const p=plan(R,nf,s);return{...p,...code(R,nf,p.G)}};if(lim<=0)throw Object.assign(Error('音だけで容量がいっぱいです。短くするか、音の細かさを下げてください'),{en:'The sound alone fills the cartridge. Shorten the clip or lower the sound quality.'});
 const fit=(lo,hi)=>{let E=enc(lo);if(E.bytes<=lim)return[lo,E];while(hi<60000&&(E=enc(hi)).bytes>lim){lo=hi;hi*=2}while(hi-lo>Math.max(1,lo*.04)){const m=(lo+hi)/2,z=enc(m);if(z.bytes>lim)lo=m;else{hi=m;E=z}}return[hi,E]};
 let[s,E]=fit(o.slack||0,16);say('fit',.5);if(R.some(S=>S.some(D=>D.U>256))){const R0=R,E0=E,s0=s;R=build(E.G);[s,E]=fit(o.slack||0,Math.max(4,s));if(E.vis>E0.vis){R=R0;E=E0;s=s0}}
 let r;for(;;){const p=plan(R,nf,s),c=code(R,nf,p.G,true);E={...p,...c};r=pack(P,c.recs,R,n,o);if(r.rom||s>=60000)break;s+=1+(s>>4)}if(!r.rom)throw Object.assign(Error('長すぎて入りません（'+r.over+' バンク要る。'+MAXB+' まで）。コマ数を下げるか、短くしてください'),{en:'Too long to fit ('+r.over+' banks needed, '+MAXB+' available). Lower the frame rate or shorten the clip.'});say('done',1);
 return{rom:r.rom,inv:new Uint8Array(nf),stat:{frames:nf,uniq,regions:n,dict:[n*256],slack:+s.toFixed(1),badPct:E.bad/(nf*W*H)*100,vis:E.vis/(nf*W*H)*100,video:E.bytes,chg:E.chg/nf,prgKB:r.np*8,chrKB:r.cs/1024,vbanks:r.vb,abanks:r.ab,tAll:Date.now()-t0},view:f=>{const o=new Int32Array(NC*2);for(const S of R){const D=S.find(D=>f>=D.a&&f<D.b);for(let i=D.o;i<D.o+D.w;i++){const g=E.G[f*NC+i];o[i*2]=D.sh[g];o[i*2+1]=D.sl[g]}}return pixels(o,0)}}}
BW.make3=make;BW.max3=MAXB-FIX;return{sets,fill,order,plan,code,pack,make}});
