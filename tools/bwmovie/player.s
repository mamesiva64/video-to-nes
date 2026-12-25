; ==== 白黒の映像を流す再生プログラム（MMC5） ====
; 画面は 256x224（上下の8ドットずつは、いつも暗い色）。8x8 ごとに 32768 種の絵柄から選ぶ（拡張 RAM モード1）
;   絵柄の番号 id = 拡張属性<<8 | タイル番号。bit14 は色の組で、1枚の絵柄の2つの面のどちらを見せるかを選ぶ
; 1コマの流れ（cfg_k=4 のとき、垂直帰線4回で映像1コマ）
;   main が次のコマを $6000（番号）と $6400（拡張属性）にほどく
;   NMI が 224 マスずつ裏の画面へ写す。最後の1つを写したら表と裏を入れかえる
;   入れかえる直前のコマの 172 行めで割りこみ、拡張 RAM を書く。光線が通りすぎた行だけを追いかけるので、画面は乱れない
; 映像のデータ（$A000 の窓）： 頭1バイト（1 明暗を逆に 2 次は次のバンク 4 絵柄の領域 8 色 16 表 128 終わり）のあと、224 マスずつ4つ
;   00nnnnnn 変えない  010nnnnn 暗  011nnnnn 明  100nnnnn 新しい番号を順に  101nnnnn 番号を並べる（1〜2バイト）  110nnnnn 続き番号  $E0 区切り  $E1 新しい番号の頭
;   $E2〜 番号を並べる（色の組が2か3）
; カラー（cfg_col=1、実験版）： 番号の上2ビットが色の組、下14ビットが絵柄。色は、黒と、3色の組が4つ
; 録音の音（cfg_aud=2）： 4081 バイトずつの DPCM を $C000 の窓に置き、鳴り終わる割りこみ（残り 864 サイクル）で次へつなぐ。
;   間に合わせるため、垂直帰線と拡張 RAM の写しの途中でも、割りこみを受ける
; 音のデータ（$8000 の窓）： 1コマ1つ。$80〜$FD は休み、$FE 終わり、$FF 次のバンク、それ以外は変わった声のしるし
BK_FIX = 127
BK_DPCM = 126
BK_NT = 125
BK_EX = 124
NTS = $6000
EXS = $6400
HOTL = $6800                 ; 1バイトで指せる 128 種の表
HOTH = $6880

.zp
sp:   .res 2
dn:   .res 2
de:   .res 2
np:   .res 2                 ; 次の新しい番号
tp:   .res 2
cnt:  .res 1
hdr:  .res 1
dq:   .res 1                 ; ほどき終えた数（0〜4）
qc:   .res 1                 ; 写し終えた数（0〜3）
tk:   .res 1                 ; 入れかえてからの垂直帰線の数
exd:  .res 1                 ; 拡張 RAM を書いた
want: .res 1                 ; 次のコマをほどいてよい
page: .res 1
vbk:  .res 1
inv:  .res 1                 ; いま逆にしている
ninv: .res 1
nreg: .res 1
ncol: .res 1                 ; 色を書きなおす
cd:   .res 1
cl:   .res 1
cpb:  .res 12                ; カラー：4つの組の3色ずつ
ad:   .res 2                 ; 音
abk:  .res 1
await_: .res 1
aon:  .res 1
am:   .res 1
at:   .res 1
fin:  .res 1
pad:  .res 1
at2:  .res 1
pcb:  .res 1                 ; 録音：いまのバンク
pca:  .res 1                 ; 録音：窓の中の場所（$00 か $40）
pcc:  .res 1                 ; 録音：残りの数
pcs:  .res 1                 ; 録音：0 使わない 1 映像を待つ 2 鳴っている
.segend
.ram
slips: .res 2                ; 間に合わなかったコマの数（検査用）
shown: .res 2                ; 見せた映像のコマの数（検査用）
.segend

.macro GET
 lda (sp,x) : inc sp : bne @s : inc sp+1
@s:
.endm

.bank 127,$e000
cfg:                          ; 変換器が書きかえる
cfg_dark:  .byte $0f
cfg_light: .byte $30
cfg_k:     .byte 4
cfg_abk:   .byte 0            ; 音の最初のバンク
cfg_aud:   .byte 0            ; 音。0 なし 1 音符 2 録音
cfg_line:  .byte 172
cfg_dadr:  .res 8
cfg_dlen:  .res 8
cfg_drate: .res 8
cfg_dlev:  .res 8
cfg_pcc:   .byte 0            ; 録音の数
cfg_prt:   .byte $8f          ; 録音の速さ（$80 は割りこみ）
cfg_plv:   .byte 50           ; はじめの高さ
cfg_col:   .byte 0            ; 1 ならカラー（黒と、3色の組4つ）
cfg_bt:    .byte 1            ; 上下の端のタイル
cfg_bx:    .byte $80          ; 上下の端の拡張属性。色の組2（いつも暗い）

reset:
 sei : cld : ldx #$40 : stx $4017 : ldx #$ff : txs : inx : stx $2000 : stx $2001 : stx $4010 : stx $4015
 bit $2002
 loop : bit $2002 : until mi
 lda #0 : tax
 loop : sta $00,x : sta $100,x : sta $200,x : sta $300,x : sta $400,x : sta $500,x : sta $600,x : sta $700,x : inx : until eq
 lda #3 : sta $5100 : lda #1 : sta $5101 : lda #2 : sta $5102 : lda #1 : sta $5103
 lda #$44 : sta $5105 : lda #0 : sta $5106 : sta $5107 : sta $5113 : sta $5130 : sta $5200 : sta $5201 : sta $5202 : sta $5204
 sta $5123 : sta $5127 : sta $512b
 lda #BK_DPCM|$80 : sta $5116 : lda cfg_line : sta $5203
 loop : bit $2002 : until mi
 lda #2 : sta $5104           ; ふつうの RAM として消しておく
 ldx #0
 loop
  lda #0 : sta NTS,x : sta NTS+$100,x : sta NTS+$200,x : sta NTS+$300,x : sta EXS,x : sta EXS+$100,x : sta EXS+$200,x : sta EXS+$300,x
  sta $5c00,x : sta $5d00,x : sta $5e00,x : sta $5f00,x : inx
 until eq
 ldx #31
 lda cfg_bx
 loop : sta $5c00,x : sta $5fa0,x : dex : until mi     ; 上下の端
 lda #1 : sta $5104
 lda #$20 : jsr clrnt : lda #$24 : jsr clrnt
restart:
 lda cfg_dark : sta cd : lda cfg_light : sta cl
 lda #0 : sta sp : sta vbk : sta inv : sta ninv : sta nreg : sta qc : sta tk : sta exd : sta dq : sta fin : sta await_ : sta shown : sta shown+1 : sta np+1 : sta ad
 lda #$a0 : sta sp+1 : lda #$80 : sta ad+1 : sta $5115 : lda #2 : sta np : lda #1 : sta want : sta ncol
 lda cfg_abk : sta abk : jsr aoff : lda #0 : sta pcs : lda cfg_aud : sta aon
 cmp #2 : if eq : jsr pcmset : end
 bit $2002
 loop : bit $2002 : until mi
 jsr setcol
 lda #0 : sta $2005 : sta $2005 : lda page : ora #$80 : sta $2000 : lda #$0a : sta $2001
 lda #$80 : sta $5204 : cli

; ==== main：次のコマをほどく ====
main:
 lda fin : if ne : jmp ended : end
 lda want : beq main
 lda #0 : sta want
 ldx #0
 jsr get : sta hdr : and #1 : sta ninv
 lda hdr : and #4 : if ne : jsr get : sta nreg : lda #2 : sta np : lda #0 : sta np+1 : end
 lda hdr : and #8 : if ne
  lda cfg_col : if ne
   ldy #0
   loop : jsr get : sta cpb,y : iny : cpy #12 : until eq
  else
   jsr get : sta cd : jsr get : sta cl
  end
  lda #1 : sta ncol
 end
 lda hdr : and #16 : if ne
  ldy #0
  loop
   GET
   sta HOTL,y : iny
  until eq
 end
 lda #<NTS : sta dn : sta de : lda #>NTS : sta dn+1 : lda #>EXS : sta de+1
 loop
  jsr quarter
  lda dn : clc : adc #224 : sta dn : sta de : if cs : inc dn+1 : inc de+1 : end
  inc dq : lda dq : cmp #4
 until eq
 lda hdr : if mi : lda #1 : sta fin : else
  and #2 : if ne : inc vbk : lda vbk : ora #$80 : sta $5115 : lda #0 : sta sp : lda #$a0 : sta sp+1 : end
 end
 jmp main

ended:                        ; 終わったら、ボタンを待って頭から
 lda want : beq ended
 loop : jsr rdpad : until eq
 loop : jsr rdpad : until ne
 sei : lda #0 : sta $2000 : sta $2001 : sta $5204
 ldx #0 : txa
 loop : sta NTS,x : sta NTS+$100,x : sta NTS+$200,x : sta NTS+$300,x : sta EXS,x : sta EXS+$100,x : sta EXS+$200,x : sta EXS+$300,x : inx : until eq
 lda #2 : sta $5104 : lda #0
 loop : sta $5c20,x : sta $5d00,x : sta $5e00,x : inx : until eq
 loop : sta $5ea0,x : inx : until eq
 lda #1 : sta $5104 : lda #0 : sta $5130
 lda #$20 : jsr clrnt : lda #$24 : jsr clrnt
 jmp restart

rdpad:                       ; 録音の太鼓（DMC）が鳴っていると読みまちがえるので、2回同じになるまで読む
 loop : jsr rd1 : sta at2 : jsr rd1 : cmp at2 : until eq
 ora #0 : rts
rd1:
 lda #1 : sta $4016 : lsr : sta $4016 : sta pad : ldx #8
 loop : lda $4016 : and #3 : cmp #1 : rol pad : dex : until eq
 lda pad : rts

get: lda (sp,x) : inc sp : if eq : inc sp+1 : end
 ora #0 : rts


quarter:                      ; 224 マス。X=0 のまま、Y がマス
 ldy #0
q_op:
 GET
 cmp #$40 : bcs q_1
 sta cnt : tya : sec : adc cnt : tay : jmp q_op          ; 変えない
q_1: cmp #$80 : bcs q_2
 cmp #$60 : and #$1f : sta cnt : lda #0 : rol : sta tp   ; 0 暗、1 明
 loop : lda tp : sta (dn),y : txa : sta (de),y : iny : dec cnt : until mi
 jmp q_op
q_2: cmp #$a0 : bcs q_3
 and #$1f : sta cnt
 loop : lda np : sta (dn),y : lda np+1 : sta (de),y : iny : inc np : if eq : inc np+1 : end : dec cnt : until mi
 jmp q_op
q_3: cmp #$c0 : bcs q_4
 and #$1f : sta cnt
 loop
  GET
  tax : if mi                  ; 128〜 は2バイトの番号、127 までは表を引く
   and #$7f : sta (de),y : ldx #0
   GET
   sta (dn),y
  else
   lda HOTL,x : sta (dn),y : lda HOTH,x : sta (de),y : ldx #0
  end
  iny : dec cnt
 until mi
 jmp q_op
q_4: cmp #$e0 : bcs q_5
 and #$1f : sta cnt
 GET
 sta tp
 GET
 sta tp+1
 loop : lda tp : sta (dn),y : lda tp+1 : sta (de),y : iny : inc tp : if eq : inc tp+1 : end : dec cnt : until mi
 jmp q_op
q_5: if eq : rts : end
 cmp #$e1 : if eq
  GET
  sta np
  GET
  sta np+1 : jmp q_op
 end
 sbc #$e2 : sta cnt           ; $E2〜$FF 番号を並べる。色の組が2か3（番号の最上位が1）
 loop
  GET
  tax : if mi
   sta (de),y : ldx #0
   GET
   sta (dn),y
  else
   lda HOTL,x : sta (dn),y : lda HOTH,x : sta (de),y : ldx #0
  end
  iny : dec cnt
 until mi
 jmp q_op

clrnt:                        ; A=上位。端の行はタイル1（2つの面とも塗り）
 bit $2002 : sta $2006 : lda #0 : sta $2006 : lda cfg_bt : ldx #32 : jsr fill : lda #0 : ldx #0 : jsr fill : jsr fill : jsr fill : ldx #128 : jsr fill
 lda cfg_bt : ldx #32 : jsr fill : lda #$aa : ldx #64
fill: loop : sta $2007 : dex : until eq
 rts

setcol:                       ; 組0 面0、組1 面1、組2 端
 lda #$3f : sta $2006 : lda #0 : sta $2006 : sta ncol
 lda cfg_col : if ne
  ldx cd
  .for i,0,4
  stx $2007 : lda cpb+\i*3 : sta $2007 : lda cpb+\i*3+1 : sta $2007 : lda cpb+\i*3+2 : sta $2007
  .endfor
  rts
 end
 ldx cd : ldy cl : lda inv : if ne : ldx cl : ldy cd : end
 stx $2007 : sty $2007 : stx $2007 : sty $2007
 stx $2007 : stx $2007 : sty $2007 : sty $2007
 lda cd : stx $2007 : sta $2007 : sta $2007 : sta $2007
 rts

; ==== 垂直帰線 ====
nmi:
 pha : txa : pha : tya : pha
 cli                          ; 録音の割りこみは、ここでも受ける
 inc tk
 lda qc : cmp #3 : bcs n_last
 cmp dq : bcs n_aud           ; まだほどけていない
 lda #BK_NT|$80 : sta $5114
 lda page : eor #1 : asl : asl : ora #$20 : ldx qc : clc : adc ntah,x : sta $2006 : lda ntal,x : sta $2006
 inc qc
 cpx #1 : bcc @a0 : beq @a1 : jsr ntcp2+0 : jmp n_scr
@a0: jsr ntcp0+0 : jmp n_scr
@a1: jsr ntcp1+0 : jmp n_scr
n_last:
 lda exd : beq n_aud
 lda #BK_NT|$80 : sta $5114
 lda page : eor #1 : asl : asl : ora #$20 : clc : adc ntah+3 : sta $2006 : lda ntal+3 : sta $2006
 jsr ntcp3+0
 lda page : eor #1 : sta page : lda nreg : sta $5130
 lda ninv : cmp inv : if ne : sta inv : inc ncol : end
 lda ncol : if ne : jsr setcol : end
 lda tk : cmp cfg_k : if ne : inc slips : if eq : inc slips+1 : end : end
 lda #0 : sta tk : sta qc : sta exd : sta dq : lda #1 : sta want
 inc shown : if eq : inc shown+1 : end
n_scr:
 lda #0 : sta $2006 : sta $2006 : sta $2005 : sta $2005 : lda page : ora #$80 : sta $2000
n_aud:
 lda aon : if ne : jsr audio : end
 lda pcs : cmp #1 : if eq : lda shown : if ne : inc pcs : lda #$1f : sta $4015 : end : end
 pla : tay : pla : tax : pla
 rti
ntah: .byte 0,1,1,2
ntal: .byte $20,$00,$e0,$c0

; ==== 172 行め：拡張 RAM ====
irq:
 pha : bit $4015 : bpl @scan
 lda pcs : cmp #2 : bne @off : dec pcc : beq @off     ; 次の録音へ
 lda pca : eor #$40 : sta pca : sta $4012 : if eq : inc pcb : lda pcb : sta $5116 : end
 lda #$1f : sta $4015 : pla : rti
@off: lda #$0f : sta $4010 : sta $4015 : pla : rti
@scan: lda $5204 : cli
 lda exd : bne @x : lda qc : cmp #3 : bne @x : lda dq : cmp #4 : bne @x
 lda tk : clc : adc #1 : cmp cfg_k : bcc @x
 lda #BK_EX|$80 : sta $5114 : jsr excp+0
 lda #1 : sta exd
@x: pla : rti

; ==== 音 ====
pcmset:                       ; 録音の用意。高さは少しずつ動かして、ぷつっと言わせない
 lda #0 : sta aon : sta pca : sta $4012 : lda #$ff : sta $4013 : lda cfg_pcc : sta pcc : lda cfg_abk : ora #$80 : sta pcb : sta $5116
 ldy #$ff
 loop : iny : sty $4011 : ldx #0
  loop : dex : until eq
  cpy cfg_plv
 until eq
 lda cfg_prt : sta $4010 : lda #1 : sta pcs : rts
aoff:
 lda #$30 : sta $4000 : sta $4004 : sta $400c : sta $5000 : sta $5004 : lda #$80 : sta $4008 : lda #8 : sta $4001 : sta $4005
 lda #0 : sta $5010 : sta $4002 : sta $4006 : sta $400a : sta $400e : sta $5002 : sta $5006
 lda #$0f : sta $4015 : lda #3 : sta $5015 : lda #0 : sta $4003 : sta $4007 : sta $400b : sta $400f : sta $5003 : sta $5007
 lda cfg_aud : cmp #1 : if eq : lda #$40 : sta $4011 : end : rts      ; 太鼓を使うときだけ、まん中へ（ぷつっと鳴るので）

.macro PULSE bit,reg
 lsr am : bcc @x
 lda (ad),y : iny : sta at : and #$3f : tax : lda voltab,x : sta \reg
 bit at : bvc @h : lda (ad),y : iny : sta \reg+2
@h: bit at : bpl @x : lda (ad),y : iny : sta \reg+3
@x:
.endm
audio:
 lda await_ : if ne : dec await_ : rts : end
 lda abk : ora #$80 : sta $5114
 ldy #0 : lda (ad),y : if mi
  cmp #$ff : if eq : inc abk : lda #0 : sta ad : lda #$80 : sta ad+1 : jmp audio : end
  cmp #$fe : if eq : lda #0 : sta aon : jmp aoff : end
  and #$7f : sta await_ : inc ad : if eq : inc ad+1 : end
  rts
 end
 sta am : iny
 PULSE 0,$4000
 PULSE 1,$4004
 PULSE 2,$5000
 PULSE 3,$5004
 lsr am : bcc @n               ; 三角
 lda (ad),y : iny : sta at : lsr : lda #$80 : bcc @t : lda #$ff
@t: sta $4008
 bit at : bvc @th : lda (ad),y : iny : sta $400a
@th: bit at : bpl @n : lda (ad),y : iny : sta $400b
@n: lsr am : bcc @d            ; ノイズ
 lda (ad),y : iny : sta at : and #$0f : ora #$30 : sta $400c
 bit at : bpl @d : lda (ad),y : iny : sta $400e
@d: lsr am : bcc @e            ; 太鼓の録音
 lda (ad),y : iny : tax : lda #$0f : sta $4015 : lda cfg_drate,x : sta $4010 : lda cfg_dlev,x : sta $4011 : lda cfg_dadr,x : sta $4012 : lda cfg_dlen,x : sta $4013 : lda #$1f : sta $4015
@e: tya : clc : adc ad : sta ad : if cs : inc ad+1 : end
 rts
voltab: .for i,0,64
 .byte (\i&$30)<<2|$30|(\i&15)
 .endfor

.res $fffa-pc
.word nmi,reset,irq

; ==== ひらいた写し ====
.bank 125,$8000
ntcp0: .for i,0,224
 lda NTS+\i : sta $2007
 .endfor
 rts
ntcp1: .for i,224,448
 lda NTS+\i : sta $2007
 .endfor
 rts
ntcp2: .for i,448,672
 lda NTS+\i : sta $2007
 .endfor
 rts
ntcp3: .for i,672,896
 lda NTS+\i : sta $2007
 .endfor
 rts
.bank 124,$8000
excp: .for i,0,896
 lda EXS+\i : sta $5c20+\i
 .endfor
 rts
