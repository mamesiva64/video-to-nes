/* ROM をページの中で動かす。const p=new BWPlayer(canvas,romBytes); p.play(); p.pause(); p.vol=0〜1 */
class BWPlayer{
 constructor(cv,rom,boost=1){this.boost=boost;this.cv=cv;cv.width=256;cv.height=240;this.g=cv.getContext('2d');this.im=this.g.createImageData(256,240);this.px=new Uint32Array(this.im.data.buffer);this.rom=rom;this.v=.7;this.on=false;this.last=0;this.acc=0;this.next=0;this.make();this.tick=this.tick.bind(this);requestAnimationFrame(t=>{this.last=t;this.tick(t)})}
 make(){this.nes=new NES(this.rom,{sampleRate:this.ac?this.ac.sampleRate:48000,strict:false,seed:1});this.nes.power();this.n=0}
 set vol(v){this.v=v;if(this.gain)this.gain.gain.value=v*this.boost}
 play(){if(!this.ac){const A=window.AudioContext||window.webkitAudioContext;if(A){try{this.ac=new A({sampleRate:48000})}catch{this.ac=new A()}try{if(navigator.audioSession)navigator.audioSession.type='playback'}catch{}this.gain=this.ac.createGain();this.gain.gain.value=this.v*this.boost;this.gain.connect(this.ac.destination);if(this.n<2)this.make()}}if(this.ac)this.ac.resume();this.on=true}
 pause(){this.on=false;if(this.ac)this.ac.suspend()}
 restart(){this.make();this.next=0;this.play()}
 stop(){this.on=false;this.dead=true;if(this.ac)this.ac.close()}
 one(){const p=(navigator.getGamepads?[...navigator.getGamepads()]:[]).find(p=>p&&p.connected);this.nes.pad[0]=(this.key?8:0)|(p&&p.buttons.some(b=>b.pressed)?8:0);this.nes.frame();this.n++;const a=this.nes.takeAudio(),ac=this.ac;if(ac&&ac.state==='running'&&a.length){const b=ac.createBuffer(1,a.length,this.nes.sampleRate);b.copyToChannel(a,0);const s=ac.createBufferSource();s.buffer=b;s.connect(this.gain);if(this.next<ac.currentTime+.004)this.next=ac.currentTime+.03;s.start(this.next);this.next+=a.length/this.nes.sampleRate}}
 draw(){this.nes.rgba(this.px);this.g.putImageData(this.im,0,0)}
 /* 音が出ている間は、音の時計で進める */
 tick(t){if(this.dead)return;requestAnimationFrame(this.tick);const dt=Math.min(100,t-this.last);this.last=t;if(!this.on)return;let k=0;const ac=this.ac;if(ac&&ac.state==='running'){this.acc=0;while(this.next<ac.currentTime+.05&&k<4){this.one();k++}}else{this.acc+=dt;while(this.acc>=16.639&&k<4){this.one();this.acc-=16.639;k++}}if(k)this.draw()}}
