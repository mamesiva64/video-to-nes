; ==== 白黒の映像を流す再生プログラム（MMC3、実験版） ====
; 画面は 256x224（上下の8ドットずつは暗い色）。横長の4つの帯に分け、帯ごとに 256 種の絵柄の組を使う
;   写すのは 232 232 232 200 マス。最後の回は、色と表裏の入れかえもするので少なくする
;   組の番号 = 4KB の絵柄バンク<<1 | 面。面は、帯ごとの色の組の並べ方で選ぶ（暗明暗明 か 暗暗明明）
; 1コマの流れは MMC5 版（player.s）と同じ。main がほどき、NMI が4回に分けて裏の画面へ写し、最後に表と裏を入れかえる
;   帯の境目（64、112、176 行め）の1行前で割りこみ、水平帰線の間に絵柄バンクを2つ差しかえる
; バンク： $8000 いつも最後から2番め（写す命令） $A000 映像か音符 $C000 DPCM $E000 いつも最後
;   $8000（選ぶレジスター）は、いつも SELV にしておく。main は $8001 へ書くだけで映像を差しかえられる
; 使う RAM は本体の 2KB だけ（カートリッジの RAM は要らない）
BK_FIX = 63
BK_NT = 62
NTS = $0400
SELV = $47
L0 = 63                      ; はじめの割りこみまでの行（描き始めの前の行から数える）
L1 = 47
L2 = 63

.zp
sp:   .res 2
dn:   .res 2
cnt:  .res 1
tp:   .res 1
hdr:  .res 1
dq:   .res 1
qc:   .res 1
tk:   .res 1
want: .res 1
page: .res 1
vbk:  .res 1
ncol: .res 1
cd:   .res 1
cl:   .res 1
nset: .res 4                 ; 次のコマの組
r0:   .res 4                 ; いま見せている帯のバンク（2KB 単位）
pln:  .res 4                 ; いま見せている帯の面
bsh:  .res 1                 ; $8000 に書いた値のひかえ
tc:   .res 1
spl:  .res 1                 ; 次に差しかえる帯
ad:   .res 2
abk:  .res 1
await_: .res 1
aon:  .res 1
am:   .res 1
at:   .res 1
fin:  .res 1
pad:  .res 1
at2:  .res 1
pcb:  .res 1
pca:  .res 1
pcc:  .res 1
pcs:  .res 1
.segend
.ram
slips: .res 2
shown: .res 2
.segend

.macro GET
 lda (sp,x) : inc sp : bne @s : inc sp+1
@s:
.endm

.bank 63,$e000
cfg:
cfg_dark:  .byte $0f
cfg_light: .byte $30
cfg_k:     .byte 4
cfg_abk:   .byte 0
cfg_dbk:   .byte 0            ; 太鼓の録音のバンク
cfg_aud:   .byte 0            ; 0 なし 1 音符 2 録音
cfg_dadr:  .res 8
cfg_dlen:  .res 8
cfg_drate: .res 8
cfg_dlev:  .res 8
cfg_pcc:   .byte 0
cfg_prt:   .byte $8f
cfg_plv:   .byte 50

reset:
 sei : cld : sta $e000 : ldx #$40 : stx $4017 : ldx #$ff : txs : inx : stx $2000 : stx $2001 : stx $4010 : stx $4015
 bit $2002
 loop : bit $2002 : until mi
 lda #0 : tax
 loop : sta $00,x : sta $100,x : sta $200,x : sta $300,x : sta $400,x : sta $500,x : sta $600,x : sta $700,x : inx : until eq
 sta $a000 : sta $a001
 ldx #5
 loop : txa : ora #$40 : sta $8000 : lda #0 : sta $8001 : dex : until mi
 loop : bit $2002 : until mi
 lda #$20 : jsr clrnt : lda #$24 : jsr clrnt
restart:
 lda cfg_dark : sta cd : lda cfg_light : sta cl
 lda #0 : sta sp : sta vbk : sta qc : sta tk : sta dq : sta fin : sta await_ : sta shown : sta shown+1 : sta ad : sta spl
 ldx #3
 loop : sta nset,x : sta r0,x : sta pln,x : dex : until mi
 lda #SELV : sta bsh : sta $8000 : lda #0 : sta $8001
 lda #$a0 : sta sp+1 : sta ad+1 : lda #1 : sta want : sta ncol
 lda cfg_abk : sta abk : jsr aoff : lda #0 : sta pcs : lda cfg_aud : sta aon
 cmp #1 : if eq : lda cfg_dbk : jsr setc : end
 lda aon : cmp #2 : if eq : jsr pcmset : end
 bit $2002
 loop : bit $2002 : until mi
 jsr setcol
 lda #0 : sta $2006 : sta $2006 : sta $2005 : sta $2005 : lda page : ora #$88 : sta $2000 : lda #$0a : sta $2001
 jsr arm : cli

; ==== main：次のコマをほどく ====
main:
 lda fin : if ne : jmp ended : end
 lda want : beq main
 lda #0 : sta want
 ldx #0
 jsr get : sta hdr : and #4 : if ne
  ldy #0
  loop : jsr get : sta nset,y : iny : cpy #4 : until eq
 end
 lda hdr : and #8 : if ne : jsr get : sta cd : jsr get : sta cl : lda #1 : sta ncol : end
 lda #<NTS : sta dn : lda #>NTS : sta dn+1
 loop
  jsr quarter
  lda dn : clc : adc #232 : sta dn : if cs : inc dn+1 : end
  inc dq : lda dq : cmp #4
 until eq
 lda hdr : if mi : lda #1 : sta fin : else
  and #2 : if ne : inc vbk : lda vbk : sta $8001 : lda #0 : sta sp : lda #$a0 : sta sp+1 : end
 end
 jmp main

ended:
 lda want : beq ended
 loop : jsr rdpad : until eq
 loop : jsr rdpad : until ne
 sei : lda #0 : sta $2000 : sta $2001 : sta $e000
 ldx #0 : txa
 loop : sta NTS,x : sta NTS+$100,x : sta NTS+$200,x : sta NTS+$280,x : inx : until eq
 lda #$20 : jsr clrnt : lda #$24 : jsr clrnt
 jmp restart

rdpad:
 loop : jsr rd1 : sta at2 : jsr rd1 : cmp at2 : until eq
 ora #0 : rts
rd1:
 lda #1 : sta $4016 : lsr : sta $4016 : sta pad : ldx #8
 loop : lda $4016 : and #3 : cmp #1 : rol pad : dex : until eq
 lda pad : rts

get: lda (sp,x) : inc sp : if eq : inc sp+1 : end
 ora #0 : rts

quarter:                      ; 232 マス（最後は 200）。X=0 のまま、Y がマス
 ldy #0
q_op:
 GET
 cmp #$40 : bcs q_1
 sta cnt : tya : sec : adc cnt : tay : jmp q_op          ; 変えない
q_1: cmp #$80 : bcs q_2
 cmp #$60 : and #$1f : sta cnt : lda #0 : rol             ; 0 暗、1 明
q_f: loop : sta (dn),y : iny : dec cnt : until mi
 jmp q_op
q_2: cmp #$a0 : bcs q_3
 and #$1f : sta cnt                                       ; 同じ番号をくり返す
 GET
 jmp q_f
q_3: cmp #$c0 : bcs q_4
 and #$1f : sta cnt                                       ; 番号を並べる
 loop
  GET
  sta (dn),y : iny : dec cnt
 until mi
 jmp q_op
q_4: cmp #$e0 : bcs q_5
 and #$1f : sta cnt                                       ; 続き番号
 GET
 sta tp
 loop : lda tp : sta (dn),y : iny : inc tp : dec cnt : until mi
 jmp q_op
q_5: rts

clrnt:                        ; A=上位。全部の組で、タイル0は暗い
 bit $2002 : sta $2006 : lda #0 : sta $2006 : ldx #0 : jsr fill : jsr fill : jsr fill : ldx #192 : jsr fill
 ldy #0
 loop : lda atr,y : ldx #8 : jsr fill : iny : cpy #8 : until eq
 rts
fill: loop : sta $2007 : dex : until eq
 rts
atr: .byte $00,$00,$55,$a5,$aa,$fa,$ff,$ff               ; 帯 0〜3 に、色の組 0〜3

setcol:                       ; 色の組 = 帯。面0 暗明暗明、面1 暗暗明明
 lda #$3f : sta $2006 : lda #0 : sta $2006 : sta ncol
 ldx cd : ldy cl
 .for i,0,4
 stx $2007 : lda pln+\i : bne @a\i
 sty $2007 : stx $2007 : jmp @b\i
@a\i: stx $2007 : sty $2007
@b\i: sty $2007
 .endfor
 rts

arm:                          ; 帯0の絵柄と、はじめの割りこみ。割りこみを止めて呼ぶ
 lda #$40 : sta $8000 : lda r0 : sta $8001 : ldx #$41 : stx $8000 : ora #2 : sta $8001 : lda #SELV : sta $8000
 lda #L0 : sta $c000 : sta $c001 : sta $e000 : sta $e001 : lda #0 : sta spl : rts

; ==== 垂直帰線 ====
nmi:
 pha : txa : pha : tya : pha : lda bsh : pha : lda #SELV : sta bsh : sta $8000
 cli
 inc tk
 lda qc : cmp #3 : bcs n_last
 cmp dq : bcs n_arm           ; まだほどけていない
 lda page : eor #1 : asl : asl : ora #$20 : ldx qc : clc : adc ntah,x : sta $2006 : lda ntal,x : sta $2006
 inc qc
 cpx #1 : bcc @a0 : beq @a1 : jsr ntcp2+0 : jmp n_scr
@a0: jsr ntcp0+0 : jmp n_scr
@a1: jsr ntcp1+0 : jmp n_scr
n_last:
 lda dq : cmp #4 : bne n_arm : lda tk : cmp cfg_k : bcc n_arm
 lda page : eor #1 : asl : asl : ora #$20 : clc : adc ntah+3 : sta $2006 : lda ntal+3 : sta $2006
 jsr ntcp3+0
 lda page : eor #1 : sta page
 .for i,0,4
 lda nset+\i : lsr : php : asl : asl : sta r0+\i : lda #0 : plp : rol : cmp pln+\i : beq @p\i : sta pln+\i : inc ncol
@p\i:
 .endfor
 lda ncol : if ne : jsr setcol : end
 lda tk : cmp cfg_k : if ne : inc slips : if eq : inc slips+1 : end : end
 lda #0 : sta tk : sta qc : sta dq : lda #1 : sta want
 inc shown : if eq : inc shown+1 : end
n_scr:
 lda #0 : sta $2006 : sta $2006 : sta $2005 : sta $2005 : lda page : ora #$88 : sta $2000
n_arm:
 sei : jsr arm : cli
 lda aon : if ne : jsr audio : lda vbk : sta $8001 : end
 lda pcs : cmp #1 : if eq : lda shown : if ne : inc pcs : lda #$1f : sta $4015 : end : end
 sei : pla : sta bsh : sta $8000 : pla : tay : pla : tax : pla
 rti
ntah: .byte 0,1,1,2
ntal: .byte $20,$08,$f0,$d8

; ==== 割りこみ ====
irq:
 pha : bit $4015 : bmi i_dmc
 ; 帯の境目の2行前の、水平帰線から来る。次の水平帰線まで待って、バンクを2つ差しかえる
 sta $e000 : txa : pha : tya : pha
 ldx spl : inx : stx spl
 lda lat-1,x : sta $c000 : sta $e001                      ; 次の境目
 ldy r0,x : lda #$40 : sta $8000 : tya : ora #2 : ldx #$41
 nop : pha : ldx #6
 loop : dex : until eq
 pla : ldx #$41
 sty $8001 : stx $8000 : sta $8001
 lda #SELV : sta $8000 : pla : tay : pla : tax : pla
 rti
lat: .byte L1,L2,255           ; 255 は、この画面ではもう来ない
i_dmc:                        ; 録音の1つが終わった。境目の割りこみを待たせないよう、すぐに受けつける
 lda #$0f : sta $4015 : cli
 lda pcs : cmp #2 : bne @off : dec pcc : beq @off
 lda pca : eor #$40 : sta pca : sta $4012 : if eq : inc pcb : lda pcb : jsr setc : end
 lda #$1f : sta $4015 : pla : rti
@off: lda #$0f : sta $4010 : pla : rti
setc:                         ; $C000 の窓を A に。途中で NMI が来てもよいよう、選んだ物をひかえておく
 sta tc : php : sei : lda #$46 : sta bsh : sta $8000 : lda tc : sta $8001 : lda #SELV : sta bsh : sta $8000 : plp : rts

; ==== 音 ====
pcmset:
 lda #0 : sta aon : sta pca : sta $4012 : lda #$ff : sta $4013 : lda cfg_pcc : sta pcc : lda cfg_abk : sta pcb : jsr setc
 ldy #$ff
 loop : iny : sty $4011 : ldx #0
  loop : dex : until eq
  cpy cfg_plv
 until eq
 lda cfg_prt : sta $4010 : lda #1 : sta pcs : rts
aoff:
 lda #$30 : sta $4000 : sta $4004 : sta $400c : lda #$80 : sta $4008 : lda #8 : sta $4001 : sta $4005
 lda #0 : sta $4002 : sta $4006 : sta $400a : sta $400e
 lda #$0f : sta $4015 : lda #0 : sta $4003 : sta $4007 : sta $400b : sta $400f
 lda cfg_aud : cmp #1 : if eq : lda #$40 : sta $4011 : end : rts

.macro PULSE bit,reg
 lsr am : bcc @x
 lda (ad),y : iny : sta at : and #$3f : tax : lda voltab,x : sta \reg
 bit at : bvc @h : lda (ad),y : iny : sta \reg+2
@h: bit at : bpl @x : lda (ad),y : iny : sta \reg+3
@x:
.endm
audio:
 lda await_ : if ne : dec await_ : rts : end
 lda abk : sta $8001
 ldy #0 : lda (ad),y : if mi
  cmp #$ff : if eq : inc abk : lda #0 : sta ad : lda #$a0 : sta ad+1 : jmp audio : end
  cmp #$fe : if eq : lda #0 : sta aon : jmp aoff : end
  and #$7f : sta await_ : inc ad : if eq : inc ad+1 : end
  rts
 end
 sta am : iny
 PULSE 0,$4000
 PULSE 1,$4004
 lsr am : lsr am              ; MMC5 の2声は、ここでは使わない
 lsr am : bcc @n
 lda (ad),y : iny : sta at : lsr : lda #$80 : bcc @t : lda #$ff
@t: sta $4008
 bit at : bvc @th : lda (ad),y : iny : sta $400a
@th: bit at : bpl @n : lda (ad),y : iny : sta $400b
@n: lsr am : bcc @d
 lda (ad),y : iny : sta at : and #$0f : ora #$30 : sta $400c
 bit at : bpl @d : lda (ad),y : iny : sta $400e
@d: lsr am : bcc @e
 lda (ad),y : iny : tax : lda #$0f : sta $4015 : lda cfg_drate,x : sta $4010 : lda cfg_dlev,x : sta $4011 : lda cfg_dadr,x : sta $4012 : lda cfg_dlen,x : sta $4013 : lda #$1f : sta $4015
@e: tya : clc : adc ad : sta ad : if cs : inc ad+1 : end
 rts
voltab: .for i,0,64
 .byte (\i&$30)<<2|$30|(\i&15)
 .endfor

.res $fffa-pc
.word nmi,reset,irq

; ==== ひらいた写し ====
.bank 62,$8000
.for q,0,4
ntcp\q:
 .for i,\q*232,min(\q*232+232,896)
 lda NTS+\i : sta $2007
 .endfor
 rts
.endfor
