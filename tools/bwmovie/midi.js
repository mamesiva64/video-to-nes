/* MIDI → 6つの声の、1コマごとのレジスターの記録。決まりだけで割りふる
   低い声 → 三角波、いちばん旋律らしい声 → 矩形1、次の旋律（なければ旋律のこだま） → 矩形2、残りの和音 → MMC5 の矩形2本で速い分散、チャンネル10 → ノイズと録音の太鼓
   トラックの名前に lead second chord bass などがあれば、それに従う */
(function(root,f){if(typeof module==='object'&&module.exports)module.exports=f();else root.BWMIDI=f()})(typeof self!=='undefined'?self:this,function(){
const FPS=60.0988,CPU=1789773;
function parse(u8){let p=0;const r8=()=>u8[p++],r16=()=>r8()<<8|r8(),r32=()=>r16()*65536+r16(),vl=()=>{let v=0,b;do{b=r8();v=v<<7|b&127}while(b&128);return v},tag=()=>String.fromCharCode(r8(),r8(),r8(),r8());
 if(tag()!=='MThd')throw Object.assign(Error('MIDI ファイルではありません'),{en:'not a MIDI file'});const hl=r32();r16();const nt=r16(),div=r16();p=8+hl;if(div&0x8000)throw Object.assign(Error('SMPTE 時間の MIDI には対応していません'),{en:'SMPTE-timed MIDI is not supported'});const tempo=[],ev=[];
 for(let t=0;t<nt&&p<u8.length;t++){const id=tag(),len=r32(),end=p+len;if(id!=='MTrk'){p=end;continue}let at=0,st=0,name='';const prog=new Uint8Array(16),on={};
  while(p<end){at+=vl();let s=u8[p];if(s&128)p++;else s=st;if(s===0xff){const ty=r8(),n=vl();if(ty===0x51)tempo.push([at,u8[p]<<16|u8[p+1]<<8|u8[p+2]]);if(ty===3)name=new TextDecoder().decode(u8.subarray(p,p+n));p+=n;continue}if(s===0xf0||s===0xf7){p+=vl();continue}st=s;const k=s>>4,c=s&15;if(k===12){prog[c]=r8();continue}if(k===13){r8();continue}const a=r8(),b=r8(),key=c*128+a;if(k===9&&b){(on[key]=on[key]||[]).push({t:at,n:a,v:b,c,p:prog[c],trk:t,name})}else if(k===8||k===9){const o=on[key]&&on[key].shift();if(o){o.e=at;ev.push(o)}}}
  for(const L of Object.values(on))for(const o of L){o.e=at;ev.push(o)}p=end}
 tempo.sort((a,b)=>a[0]-b[0]);if(!tempo.length||tempo[0][0]>0)tempo.unshift([0,500000]);const sec=t=>{let s=0;for(let i=0;i<tempo.length;i++){const e=tempo[i+1]?Math.min(t,tempo[i+1][0]):t;if(e<=tempo[i][0])break;s+=(e-tempo[i][0])*tempo[i][1]/div/1e6}return s};
 for(const o of ev){o.t=sec(o.t);o.e=sec(o.e)}return ev.sort((a,b)=>a.t-b.t||a.n-b.n)}

/* 音色：[音色の幅, 音量の動き, のばす音量, ゆらす]。GM の番号のかたまりで選ぶ */
const TIM=[[1,[13,12,10,9,8,7,6,6,5,5,4,4],3,0],[2,[12,9,7,6,5,4,3,2],1,0],[2,[11,11,10],10,0],[1,[13,11,9,8,7,6,5,4],3,0],[3,[12,10,8,6],0,0],[2,[7,9,10,11],10,1],[2,[6,8,9],9,1],[1,[12,13,12],11,1],[1,[11,12],10,1],[2,[10,11],10,1],[2,[13,12,11],10,1],[1,[5,6,7,8],8,0],[1,[11,9,8,7],5,0],[1,[12,10,8,6,5],3,0],[2,[12,8,5,3],1,0],[1,[10],8,0]];
const per=(n,tri)=>{const p=Math.round(CPU/((tri?32:16)*440*2**((n-69)/12))-1);return p<8?8:p>2047?2047:p};
/* 太鼓：[ノイズの音量の動き, 周期, 録音 kick0 snare1 tom2] */
const DR=n=>n===35||n===36?[[8,4,1],12,0]:n===38||n===40?[[13,11,9,7,5,4,3,2,1],5,1]:n===37||n===39?[[9,7,5,3,2,1],5,-1]:n===46?[[8,7,6,5,5,4,4,3,3,2,2,1],1,-1]:[42,44,54,69,70].includes(n)?[[6,3,1],0,-1]:[49,52,55,57].includes(n)?[[13,12,11,10,9,9,8,8,7,7,6,6,5,5,5,4,4,4,3,3,3,2,2,2,1,1,1],3,-1]:n===51||n===53||n===59?[[5,4,3,2,2,1,1],0,-1]:n>=41&&n<=50?[[6,4,2,1],10,2]:[[5,2],4,-1];

function arrange(ev,o={}){const T=Math.ceil((ev.reduce((m,e)=>Math.max(m,e.e),0)+.4)*FPS),len=o.ticks?Math.min(T,o.ticks):T,G={},dr=[];
 for(const e of ev){e.a=Math.round(e.t*FPS);e.z=Math.max(e.a+2,Math.round(e.e*FPS));if(e.c===9)dr.push(e);else(G[e.trk+'/'+e.c]??={name:e.name,p:e.p,ev:[]}).ev.push(e)}
 const L=Object.values(G);for(const g of L){let poly=0;g.avg=g.ev.reduce((s,e)=>s+e.n,0)/g.ev.length;for(let i=1;i<g.ev.length;i++)if(g.ev[i].a<g.ev[i-1].z-3)poly++;g.poly=poly/g.ev.length;g.dur=g.ev.reduce((s,e)=>s+e.z-e.a,0);g.has=r=>r.test(g.name.toLowerCase())}
 const take=f=>{const i=L.findIndex(f);return i<0?null:L.splice(i,1)[0]},best=f=>{if(!L.length)return null;let b=0;L.forEach((g,i)=>{if(f(g)>f(L[b]))b=i});return f(L[b])>0?L.splice(b,1)[0]:null};
 const bass=take(g=>g.has(/bass|ベース|低/))||take(g=>g.p>=32&&g.p<40)||best(g=>g.avg<54?60-g.avg:0),lead=take(g=>g.has(/lead|melo|vocal|メロ|主/))||best(g=>g.dur*(1.05-g.poly)*(g.avg/60)**2),sec=take(g=>g.has(/second|harm|counter|副|対/))||best(g=>g.poly<.25&&g.avg>58?g.dur:0),rest=L;
 /* 1つの声：高い方（低い方）の音を選び、毎コマの [音量, 音色, 周期] にする */
 const mono=(g,tri)=>{const w=new Array(len).fill(null);if(!g)return w;for(const e of g.ev)for(let t=e.a;t<Math.min(e.z,len);t++){const c=w[t];if(!c||(tri?e.n<c.n:e.n>c.n)||c.a<e.a&&c.z-e.a<4)w[t]=e}return w};
 const voice=(w,gain,delay=0)=>{const o=new Array(len).fill(null);let last=null,rel=0;for(let t=0;t<len;t++){const e=t>=delay?w[t-delay]:null,k=t-delay;if(e){const m=TIM[e.p>>3],i=k-e.a,v=(m[1][i]??Math.max(m[2],m[1].at(-1)-Math.floor((i-m[1].length)/14)))*(.55+.45*e.v/127)*gain;let p=per(e.n);if(m[3]&&i>16&&e.z-e.a>20){p+=Math.round(Math.sin((i-16)*.62)*Math.min(1,(i-16)/18)*p*.0055)}o[t]=last={v:Math.max(1,Math.round(v)),d:m[0],p};rel=0}else if(last&&++rel<7){const v=Math.round(last.v*[.5,.4,.3,.22,.15,.1][rel-1]);o[t]=v?{...last,v}:null}}return o};
 const P1=voice(mono(lead),1),P2=sec?voice(mono(sec),.78):voice(mono(lead),.4,14);
 /* 和音：鳴っている音を 1 コマずつ回す。2本に、下と上を分ける */
 const ch=[[],[]];if(rest.length){const act=Array.from({length:len},()=>[]);for(const g of rest)for(const e of g.ev)for(let t=e.a;t<Math.min(e.z,len);t++)act[t].push(e);for(let q=0;q<2;q++)for(let t=0;t<len;t++){const a=act[t].sort((x,y)=>x.n-y.n);if(!a.length)continue;const half=a.length>1?q?a.slice(a.length>>1):a.slice(0,a.length+1>>1):a,use=a.length>3&&!o.two?half:a,e=use[((t>>1)+(a.length>3?0:q))%use.length],m=TIM[e.p>>3],i=t-e.a,v=(m[1][i]??m[2])*(.55+.45*e.v/127)*(o.two?.72:.52);if(v>=.5)ch[q][t]={v:Math.max(1,Math.round(v)),d:q?1:m[0],p:per(e.n)}}}
 /* o.two：本体の矩形2本だけ（MMC3）。2つめの旋律が休んでいる所に、和音を入れる */
 if(o.two){for(let t=0;t<len;t++)P2[t]=(sec?P2[t]||ch[0][t]:ch[0][t]||P2[t])||null;ch[0]=[];ch[1]=[]}
 const bw=mono(bass,true),nz=new Array(len).fill(null),dm=new Array(len).fill(-1);for(const e of dr){const[v,p,s]=DR(e.n);for(let i=0;i<v.length&&e.a+i<len;i++){const x=Math.round(v[i]*(.45+.55*e.v/127)),c=nz[e.a+i];if(x&&(!c||x>=c.v||c.o!==e&&i===0&&x>=c.v-2))nz[e.a+i]={v:x,p,o:e}}if(s>=0&&e.a<len&&(dm[e.a]<0||s===1))dm[e.a]=s}
 /* 記録にする。前のコマから変わった物だけ */
 const out=[],pv=[{},{},{},{}],src=[P1,P2,ch[0],ch[1]];let tl=-1,th=-1,ton=0,nv=-1,np=-1,wait=0;const flush=()=>{while(wait>0){const n=Math.min(wait,126);out.push([0x80|n-1]);wait-=n}};
 for(let t=0;t<len;t++){const r=[0];for(let i=0;i<4;i++){const s=src[i][t]||{v:0,d:pv[i].d||0,p:pv[i].p??-1},q=pv[i],lo=s.p>=0&&(s.p&255)!==q.lo,hi=s.p>=0&&s.p>>8!==q.hi;if(s.v!==q.v||s.d!==q.d&&s.v||s.v&&(lo||hi)){r[0]|=1<<i;const L=s.v&&lo,U=s.v&&hi;r.push(s.v|(s.d||0)<<4|(L?64:0)|(U?128:0));if(L)r.push(q.lo=s.p&255);if(U)r.push(q.hi=s.p>>8);q.v=s.v;q.d=s.d;if(s.v)q.p=s.p}}
  const b=bw[t],on=b&&!(b.z-t<=2&&b.z-b.a>4)?1:0,p=b?per(b.n+(t===b.a&&b.n<60?12:0),true):0;if(on!==ton||on&&((p&255)!==tl||p>>8!==th)){r[0]|=16;const L=on&&(p&255)!==tl,U=on&&p>>8!==th;r.push(on|(L?64:0)|(U?128:0));if(L)r.push(tl=p&255);if(U)r.push(th=p>>8);ton=on}
  const n=nz[t]||{v:0,p:np};if(n.v!==nv||n.v&&n.p!==np){r[0]|=32;const U=n.v&&n.p!==np;r.push(n.v|(U?128:0));if(U)r.push(np=n.p);nv=n.v}if(dm[t]>=0){r[0]|=64;r.push(dm[t])}
  if(r[0]){flush();out.push(r)}else wait++}
 flush();return{ticks:out,len,parts:{lead:lead?.name,second:sec?.name??'（旋律のこだま）',bass:bass?.name,chords:rest.map(g=>g.name),drums:dr.length},bytes:out.reduce((s,r)=>s+r.length,0)}}
return{parse,arrange}});
