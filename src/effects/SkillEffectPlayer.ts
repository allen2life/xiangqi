import { Container, Graphics, Sprite, Text } from 'pixi.js';
import gsap from 'gsap';
import { lastOnRay, logicalToScreen, getCellSize } from '../utils/coord';
import { PieceType as P, type ResolveStep, type Point } from '../core/types';
import { type EffectTheme } from './EffectTheme';
import type { CharacterShatterPool } from './CharacterShatterPool';
import { getBattleSpeed, onBattleSpeedChange } from '../utils/battleSpeed';

import { CONFIG } from '../config';
import { GLYPH_TIMING } from './EffectConstants';

type XY = {x:number; y:number};
type Playback = {
  at?: (point: Point) => Container | undefined;
  board?: {cols:number; rows:number};
  lastKill?: number;
  onCast?: (index:number) => void;
  onLaunch?: (index:number) => void;
  onHit?: (index:number) => void;
  onRemove?: (index:number, skipped:boolean) => void;
};
const screen = (p:Point) => logicalToScreen(p.col,p.row);
const same = (a:Point,b:Point) => a.col===b.col && a.row===b.row;
const mix = (a:number,b:number,t:number) => a+(b-a)*t;
const clamp = (n:number) => Math.min(1,Math.max(0,n));
const out = (n:number) => 1-(1-clamp(n))**3;
const gold = 0xffd365, white = 0xfff3cc, ink = 0x281516;
const baseType: Partial<Record<P,P>> = {
  [P.HORSE_IRON]: P.HORSE, [P.CHARIOT_TANK]: P.CHARIOT,
  [P.ELEPHANT_MENMA]: P.ELEPHANT, [P.PAWN_ENGINEER]: P.PAWN,
};
const letters: Partial<Record<P,string>> = {
  pawn:'兵', horse:'馬', cannon:'炮', chariot:'車', elephant:'相', advisor:'仕', general:'帥',
  loong_piece:'龍', loong_flame:'龍',
};

export class SkillEffectPlayer {
  private activeTl: gsap.core.Timeline | null = null;
  private reduceMotion = typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  private shakeTarget: Container | null = null;
  private cleanup?: () => void;
  private sprites: Sprite[] = [];
  private skipped = false;
  private offSpeed = onBattleSpeedChange(() => this.syncSpeed());
  onStepClimax: (() => void) | null = null;

  constructor(private theme: EffectTheme, private pool?: CharacterShatterPool | null) {}
  setTheme(theme: EffectTheme) { this.theme = theme; }
  setShatterPool(pool: CharacterShatterPool | null) { this.pool = pool; }
  setShakeTarget(target: Container | null) { this.shakeTarget = target; }
  setReduceMotion(flag:boolean) { this.reduceMotion = flag; }
  get reduced() { return this.reduceMotion; }

  private replaySpeed?: number;
  setReplaySpeed(speed:number) { this.replaySpeed=speed; this.syncSpeed(); }
  private syncSpeed() {
    const slow = typeof window !== 'undefined' && (window as Window & {__fxSlow?:number}).__fxSlow;
    this.activeTl?.timeScale((this.replaySpeed ?? getBattleSpeed()) / (slow && slow>0 ? slow : 1));
  }
  skip() {
    this.skipped = true;
    this.activeTl?.progress(1,false);
  }
  destroy() {
    this.activeTl?.kill();
    this.cleanup?.();
    this.offSpeed();
    for (const sprite of this.sprites) sprite.destroy();
    this.sprites.length=0;
    this.onStepClimax = null;
  }

  // One clock for the whole turn. Each hit commits once, even if a seek skips
  // over several steps. No delayed callbacks may survive a scene change.
  playSteps(layer:Container, steps:ResolveStep[], types:P[], done:()=>void, opts:Playback = {}) {
    this.activeTl?.kill();
    this.cleanup?.();
    if (!steps.length) { done(); return; }
    this.skipped = false;
    const root = layer.addChild(new Container());
    root.eventMode = 'none';
    const leased: Sprite[] = [];
    const stage = this.shakeTarget;
    const home = stage && {x:stage.x,y:stage.y,sx:stage.scale.x,sy:stage.scale.y};
    const original = new Map<Container,number>();
    const platforms = new Map<Container,number>();
    const remember = (obj:Container | undefined) => {
      if (obj && !original.has(obj)) original.set(obj,obj.alpha);
      return obj;
    };
    this.cleanup = () => {
      if (home && stage && !stage.destroyed) {
        stage.position.set(home.x,home.y);
        stage.scale.set(home.sx,home.sy);
      }
      platforms.forEach((y,c)=>{ if (!c.destroyed) c.y=y; });
      original.forEach((alpha,c) => { if (!c.destroyed) c.alpha = alpha; });
      // Keep a bounded set of glyph sprites. Textures belong to the immutable atlas.
      for (const sprite of leased) {
        if (this.sprites.length>=192) break;
        sprite.removeFromParent();
        this.sprites.push(sprite);
      }
      root.destroy({children:true});
      this.activeTl = null;
      this.cleanup = undefined;
    };
    const tl = this.activeTl = gsap.timeline({paused:true,onComplete:()=>{this.cleanup?.();done();}});
    this.syncSpeed();
    const removed: Point[] = [];
    const at = (p:Point) => removed.some(r=>same(r,p)) ? undefined : opts.at?.(p);
    const small = this.reduceMotion;
    const cell = getCellSize();
    const size = Math.round(25*cell/60)*2-3;
    const width = typeof window==='undefined' ? 800 : window.innerWidth;
    const height = typeof window==='undefined' ? 800 : window.innerHeight;
    const lean = small || (typeof navigator!=='undefined' && navigator.hardwareConcurrency<=4);
    const {primary,secondary,accent} = this.theme.palettes;
    const pigment = this.theme.name==='水墨' ? ink : this.theme.name==='金銮' ? white : gold;
    let start = 0, combo = 0;

    steps.forEach((step,index) => {
      const meeting = step.playerPieceIndex===-1;
      const enemyIntercept = !!step.enemyInterceptType;
      const type = types[index] ?? P.PAWN;
      const base = baseType[type] ?? type;
      const dragon = base===P.LOONG_PIECE || base===P.LOONG_FLAME;
      const hero = base!==type;
      const src = screen(step.origin);
      const source = remember(at(step.origin));
      const glyph = remember(source?.getChildByLabel('glyph') ?? undefined);
      const sourceAlpha = glyph?.alpha ?? 1;
      const kills = step.targets.filter(t=>t.eid);
      const finishing = opts.lastKill===index;
      const rank = combo;
      if (kills.length && !enemyIntercept) combo++;
      const targets = [...step.targets.filter(t=>!meeting || !same(t,step.origin)),...step.resisted??[]];
      const general = kills.find(p=>at(p)?.label===P.GENERAL) ?? (meeting ? kills[kills.length-1] : undefined);
      if (!targets.length && !dragon) return;
      const timing = GLYPH_TIMING[base] ?? GLYPH_TIMING.loong_piece;
      const pace = enemyIntercept ? .68 : 1;
      const cast = small ? .045 : meeting ? .70 : timing[0]*(1-Math.min(rank,2)*.1)*pace;
      const flight = small ? .085 : meeting ? .15 : timing[1]*(enemyIntercept ? .85 : 1);
      const hit = cast+flight;
      const tail = small ? .10 : meeting ? .65 : general ? .42 : (timing[2]*pace)+(finishing ? .045 : 0);
      const duration = hit+tail;
      const group = root.addChild(new Container());
      group.visible = false;
      const key = (enemyIntercept ? this.pool?.getEnemyKey(type) : this.pool?.getPlayerKey(type)) ?? '';
      const parts = this.pool?.getStrokes(key);
      const rich = !lean && targets.length<=4;
      const color = enemyIntercept ? CONFIG.COLORS.ENEMY_STROKE_ATTACK
        : (meeting || rank>0 ? gold : pigment);
      const make = (k:string,id?:number,tint=color) => {
        const tex = id===undefined ? this.pool?.getMask(k) ?? this.pool?.getFullTexture(k)
          : this.pool?.getStrokes(k)?.[id]?.texture;
        const obj = tex ? this.sprites.pop() ?? new Sprite(tex) : new Text({text:letters[base]??'龍',
          style:{fontFamily:'KaiTi,serif',fontSize:48,fontWeight:'bold'}});
        if (tex && obj instanceof Sprite) {
          obj.texture=tex;
          leased.push(obj);
        }
        obj.anchor.set(.5);
        obj.tint = tint;
        group.addChild(obj);
        return obj;
      };
      const pose = (obj:Sprite|Text,x:number,y:number,s:number,a:number,rot=0,sy=s) => {
        obj.visible = a>0;
        if (!obj.visible) return;
        obj.position.set(x,y);
        obj.scale.set(s*size/64,sy*size/64);
        obj.rotation = rot;
        obj.alpha = clamp(a);
      };
      const ring = (r:number,c:number,w=2) =>
        group.addChild(new Graphics().circle(0,0,r).stroke({color:c,width:w}));
      const shade = meeting && !small ? group.addChild(new Graphics()
        .rect(-cell,-cell,width+2*cell,height+2*cell).fill(0x100c10)) : null;
      const palace = base===P.GENERAL && opts.board && !meeting && !enemyIntercept ? group.addChild(new Graphics()) : null;
      if (palace && opts.board) {
        const {cols,rows} = opts.board;
        const a = logicalToScreen(Math.floor(cols/2)-1,rows-3);
        const b = logicalToScreen(Math.floor(cols/2)+1,rows-1);
        palace.rect(a.x,a.y,b.x-a.x,b.y-a.y).moveTo(a.x,a.y).lineTo(b.x,b.y)
          .moveTo(b.x,a.y).lineTo(a.x,b.y).stroke({color:gold,width:2});
      }
      const title = meeting && typeof document!=='undefined' ? group.addChild(new Text({text:'王見王',style:{
        fontFamily:'STKaiti,KaiTi,serif',fontSize:Math.round(cell*.81),fontWeight:'900',
        fill:gold,letterSpacing:cell*.09,stroke:{color:ink,width:4}}})) : null;
      if (title && general) {
        title.anchor.set(.5);
        title.position.set((src.x+screen(general).x)/2,(src.y+screen(general).y)/2);
      }
      const lift = make(key,undefined,enemyIntercept ? CONFIG.COLORS.THREAT_LINE : white);
      const originPulse = enemyIntercept ? ring(size*.56,CONFIG.COLORS.THREAT_LINE,2.4) : null;
      if (originPulse) originPulse.position.set(src.x,src.y);
      const split = !small && parts && this.pool?.getMask(key)
        ? parts.map((_,i)=>make(key,i,color)) : [];
      const previous = steps[index-1];
      const opened = previous?.targets.find(p=>targets.some(t=>{
        const dx=t.col-step.origin.col,dy=t.row-step.origin.row;
        const bx=p.col-step.origin.col,by=p.row-step.origin.row;
        if (base===P.HORSE) return bx===Math.trunc(dx/2) && by===Math.trunc(dy/2);
        return dx*by===dy*bx && bx*dx+by*dy>0 && bx*bx+by*by<dx*dx+dy*dy;
      }));
      const relay = opened && !small ? make(key,base===P.HORSE ? 6 : 0,white) : null;
      const next=steps[index+1];
      const breaks = next && types[index+1]===P.HORSE && !small ? step.targets.filter(p=>next.targets.some(t=>
        p.col===next.origin.col+Math.trunc((t.col-next.origin.col)/2) &&
        p.row===next.origin.row+Math.trunc((t.row-next.origin.row)/2)
      )).map(p=>{
        const a=screen(next.origin),b=screen(p);
        const mark=group.addChild(new Graphics().moveTo(-6,4).lineTo(-2,-4).moveTo(1,4).lineTo(5,-4)
          .stroke({color:0xb12a19,width:2.5}));
        mark.position.set((a.x+b.x)/2,(a.y+b.y)/2);
        return mark;
      }) : [];
      const paths = targets.map((target,i)=>{
        const dst = screen(target), dx=dst.x-src.x, dy=dst.y-src.y;
        const length = Math.hypot(dx,dy) || 1, angle = Math.atan2(dy,dx);
        const resisted = step.resisted?.includes(target);
        const victim = remember(at(target));
        const enemyType = victim?.label as P;
        const ally = 'aid' in target && target.aid;
        const victimKey = (ally ? this.pool?.getPlayerKey(enemyType) : this.pool?.getEnemyKey(enemyType)) ?? '';
        const obstacle = enemyType===P.CITY || enemyType===P.STATUE;
        const slash = base===P.CHARIOT || base===P.ADVISOR;
        const upright = Math.abs(dx)<Math.abs(dy);
        let ids:number[] = [];
        switch(base) {
          case P.CHARIOT: ids=[upright ? 6 : dx<0 ? 0 : 5]; break;
          case P.ADVISOR: ids=[dx*dy>0 ? 2 : 3]; break;
          // Fire the whole character. Only impact sparks use the 火 strokes.
          case P.CANNON: break;
          case P.PAWN: if (dx && !hero) ids=[dx<0?5:6]; else if (targets.length>1 || hero) ids=[0,1,2,3,4]; break;
          case P.GENERAL: if (!meeting) ids=upright ? [4,6] : [2,3]; break;
          case P.HORSE: if (targets.length>2) ids=[0,1,2,3,4,5,6+i%4]; break;
          case P.LOONG_PIECE: case P.LOONG_FLAME: ids=parts?.map((_,j)=>j) ?? []; break;
        }
        // One projectile travels to the farthest contact. Earlier targets still
        // get their own impact as the projectile passes through them.
        const end = base === P.CANNON ? lastOnRay(step.origin, target, targets) : undefined;
        const pierced = end && !same(end, target);
        const contactTime = pierced && !small
          ? cast + flight * length / Math.hypot(screen(end).x - src.x, screen(end).y - src.y)
          : hit;
        if (!this.pool?.getMask(key) || small) ids=[];
        const shots = pierced ? [] : ids.length ? ids.map(j=>make(key,j)) : [make(key)];
        const shadow = pierced ? null : make(key,ids.length===1 ? ids[0] : undefined,pigment===ink ? gold : ink);
        const brushShadow = ids.length>1 && !dragon && !lean ? ids.map(j=>make(key,j,pigment===ink?white:ink)) : [];
        for (const shot of shots) group.setChildIndex(shot,group.children.length-1);
        const cannon = base===P.CANNON && !small && !pierced;
        const edge = cannon ? make(key,undefined,color===ink ? gold : ink) : null;
        if (edge) group.setChildIndex(edge,group.getChildIndex(shots[0]));
        const trail = !small && !pierced && !cannon && (rich || hero || rank>=2) ? make(key,ids.length===1 ? ids[0] : undefined,hero ? primary : accent) : null;
        const sparks = !lean && parts && (base===P.HORSE || base===P.CANNON || hero)
          ? (base===P.HORSE ? [6,7,8,9] : [0,1,2,3]).map(j=>make(key,j,white)) : [];
        const axis = meeting && !small && this.pool?.getMask(key) && target===general ? make(key,6,gold) : null;
        const king = axis ? make(victimKey,undefined,white) : null;
        if (axis) group.setChildIndex(axis,shade ? 1 : 0);
        const screenStep = Math.max(Math.abs(target.col-step.origin.col),Math.abs(target.row-step.origin.row));
        let bridge: Container | undefined, fraction=.5;
        if (base===P.CANNON && !pierced) {
          for (let n=1;n<screenStep;n++) {
            bridge=at({col:step.origin.col+Math.sign(dx)*n,row:step.origin.row+Math.sign(dy)*n});
            if (bridge) {fraction=n/screenStep;break;}
          }
        }
        const marker = bridge || base===P.ELEPHANT || base===P.HORSE ? ring(bridge ? size*.58 : size*.105,white) : null;
        const burst = ring(size*.49,resisted ? 0x81faff : enemyIntercept ? CONFIG.COLORS.THREAT_LINE : accent,resisted?3:enemyIntercept?2.4:1.5);
        burst.position.set(dst.x,dst.y);
        const cracks = obstacle && !resisted ? group.addChild(new Graphics()) : null;
        if (cracks) {
          cracks.position.set(dst.x,dst.y);
          cracks.rotation=angle;
          for (let j=-1;j<=1;j++) cracks.moveTo(-size*.45,0).lineTo(-size*.13,j*size*.09)
            .lineTo(0,-j*size*.07).lineTo(size*.4,j*size*.32).stroke({color:ink,width:2});
        }
        const plane = base===P.ADVISOR ? (dx*dy>0 ? 2 : 3) : upright ? 1 : 0;
        const halves = slash && !small && !resisted ? this.pool?.getHalves(victimKey,plane)?.map(tex=>{
          const half=group.addChild(new Sprite(tex));
          half.anchor.set(.5);
          return half;
        }) : undefined;
        const shards = resisted || small ? [] : (this.pool?.getStrokes(victimKey)??[]).map((s,j)=>({
          obj:make(victimKey,j,enemyIntercept ? CONFIG.COLORS.THREAT_LINE : primary), x:(s.centroid.x-32)/64, y:(s.centroid.y-32)/64,
        }));
        const chips = !lean && !resisted ? Array.from({length:obstacle?9:rich?5:2},(_,j)=>
          group.addChild(new Graphics().poly([0,0,cell*(obstacle?.2:.09),-2,3,cell*(obstacle?.14:.06)])
            .fill(obstacle ? (j%2?0x857769:0xcbb69c) : j%2?secondary:accent))) : [];
        const legX = src.x+(Math.abs(target.col-step.origin.col)===2?dx/2:0);
        const legY = src.y+(Math.abs(target.row-step.origin.row)===2?dy/2:0);
        const initialY = bridge?.y ?? 0;
        if (bridge) platforms.set(bridge,initialY);
        const stagger = base===P.HORSE && targets.length>2 ? Math.floor(i/2)*.045 : 0;
        const heavy = base===P.ELEPHANT || base===P.HORSE;
        const centre = ids.length===1 && parts ? parts[ids[0]]?.centroid : null;
        const turn = slash && !small ? angle-(ids[0]===6 || (base===P.ADVISOR && ids[0]===3)?Math.PI/2:0) : 0;
        const rotation = turn>Math.PI/2 ? turn-Math.PI : turn< -Math.PI/2 ? turn+Math.PI : turn;
        return (time:number) => {
          const t = clamp(((time-cast)/flight-stagger)/(1-stagger));
          const elapsed = time-contactTime;
          const impact = clamp(elapsed/tail);
          const scatter = clamp((impact-(meeting?.11:.19))/(meeting?.5:.81));
          const fade = (small ? out(t) : out(t*5))*(1-clamp(impact*3));
          const bridgePulse = Math.max(0,1-Math.abs(t-fraction)*screenStep*.95);
          if (bridge && !bridge.destroyed && !small) bridge.y=initialY+bridgePulse*cell*.055;
          if (marker) {
            marker.position.set(base===P.HORSE ? legX : src.x+dx*fraction,base===P.HORSE ? legY : src.y+dy*fraction);
            marker.alpha = (bridge ? .25+.75*bridgePulse : .8)*(1-clamp(impact*3));
            marker.scale.set(1+.12*bridgePulse);
          }
          if (axis && king) {
            const a=out((time-.30)/.18);
            pose(axis,src.x+dx*a*.5,src.y+dy*a*.5,1.1,a*(1-clamp(impact*3)),angle-Math.PI/2,a*length/(size*.6));
            pose(king,dst.x,dst.y,1+.22*a,out((time-.15)/.15)*(1-clamp(impact*3)));
          }
          if (!shadow || time<cast) {
            shots.forEach(s=>s.alpha=0);
            brushShadow.forEach(s=>s.alpha=0);
            if (shadow) shadow.alpha=0;
            if (edge) edge.alpha=0;
            if (trail) trail.alpha=0;
          } else {
            let x=src.x+dx*t, y=src.y+dy*t;
            let scale=meeting?1.72:targets.length>4?.78:hero?1.32:1.13;
            let sy=scale, rot=0;
            if (small) { x=dst.x; y=dst.y; scale=sy=1; }
            else if (slash && ids.length) {
              const reach = out(t)*length;
              rot=rotation*out(t*2);
              const verticalStroke = ids[0]===6 || base===P.ADVISOR && ids[0]===3;
              const stretch = (.43*size+reach)/(size*(base===P.ADVISOR?.43:.63));
              scale=verticalStroke ? 1.55 : stretch;
              sy=verticalStroke ? stretch : 1.55;
              x=src.x+dx*out(t)*.5; y=src.y+dy*out(t)*.5;
            } else if (base===P.CANNON) {
              const h = Math.sin(Math.PI*.5*(t<fraction ? t/fraction : (1-t)/(1-fraction)));
              const lift = cell*h;
              pose(shadow,x+.27*lift,y+.42*lift,cell*(.62-.09*h)/size,fade*(.65-.16*h));
              y-=.15*lift;
              scale=cell*(.72+.48*h)/size;
              sy=scale*(1-.09*h);
            } else if (base===P.HORSE) {
              const jump = Math.sin(Math.PI*t);
              const stride = clamp((t-.30)/.62);
              x=mix(src.x,legX,out(t/.57))+stride*(dst.x-legX);
              y=mix(src.y,legY,out(t/.57))+stride*(dst.y-legY)-jump*cell*.58;
              scale*=1+.36*jump; sy=scale*(1+.15*jump);
              rot=.12*Math.sign(dx)*jump;
            } else if (base===P.ELEPHANT) {
              y-=cell*.56*Math.sin(Math.PI*t);
              scale=sy=(hero?1.6:1.25)+.55*Math.sin(Math.PI*t);
            } else if (base===P.PAWN) {
              scale=sy=dx ? 1.75 : 1.12;
              rot=dx ? Math.sign(dx)*.4 : -.10*(1-t);
              if (hero) y-=cell*.22*Math.sin(t*Math.PI*2);
            } else if (meeting) {
              x=src.x+dx*t*t; y=src.y+dy*t*t;
            }
            if (centre) {
              const ox=(centre.x-32)*size*scale/64,oy=(centre.y-32)*size*sy/64;
              x-=Math.cos(rot)*ox-Math.sin(rot)*oy;
              y-=Math.sin(rot)*ox+Math.cos(rot)*oy;
            }
            if (resisted) { x-=dx*.18*impact; y-=dy*.18*impact; rot+=impact*.8; }
            if (edge) pose(edge,x+cell*.012,y+cell*.028,scale,fade*.85,rot,sy);
            else pose(shadow,x+1.5,y+2,scale,fade*(ids.length>1?.26:.8),rot,sy);
            if (trail) pose(trail,x-dx*.065,y-dy*.065,scale,fade*(hero||rank>1?.65:.36),rot,sy);
            shots.forEach((s,j)=>{
              const wave = dragon && !small ? Math.sin(Math.PI*t) : 0;
              const shift = wave*cell*Math.sin(t*8-j*.58)*.42;
              if (brushShadow[j]) pose(brushShadow[j],x+1.4,y+1.8,scale,fade*.94,rot,sy);
              pose(s,x+shift*dy/length-wave*j*dx*.027,y-shift*dx/length-wave*j*dy*.027,
                scale,fade,rot,sy);
              s.tint = elapsed>=0 ? white : color;
            });
          }
          burst.alpha = small ? (elapsed>=0 ? 1-impact : 0) : (elapsed>=0 ? 1-out(impact) : 0);
          burst.scale.set(.74+out(impact)*(resisted?.35:1.05));
          if (cracks) cracks.alpha=elapsed>=0 ? 1-scatter : 0;
          if (victim && !victim.destroyed && !resisted && elapsed>=0) {
            victim.alpha = 1-clamp(impact*(obstacle?2.4:4));
          }
          sparks.forEach((s,j)=>{
            const a=j*Math.PI/2+.45;
            pose(s,dst.x+Math.cos(a)*size*out(scatter),dst.y+Math.sin(a)*size*out(scatter),
              1.35,elapsed>=0 ? 1-scatter : 0,scatter*(j%2?1:-1));
          });
          const separate = out(impact*4)*size*.16;
          halves?.forEach((half,j)=>{
            const d=(j?1:-1)*separate;
            half.tint=impact<.14 ? white : primary;
            pose(half,dst.x+(plane===0?0:plane===1?d:plane===2?-.707*d:.707*d),
              dst.y+(plane===1?0:plane===0?d:.707*d),1,elapsed>=0 ? 1-clamp((impact-.21)*10) : 0);
          });
          shards.forEach(({obj,x,y},j)=>{
            const q = clamp(scatter*(meeting?1.45:1)-(meeting?j*.032:0));
            const a=Math.atan2(y,x)+Math.sin(j*3.7)*.62;
            const far=size*(.44+.35*(j%3))*(base===P.CANNON||meeting?1.32:.79);
            const cut = Math.sign(dx*y-dy*x || (j%2?1:-1))*out(impact*4)*size*.16;
            const push = base===P.PAWN ? out(impact)*.42*size : 0;
            const sx = (slash ? -cut*dy : push*dx)/length;
            const sy = (slash ? cut*dx : push*dy)/length;
            const crush = heavy ? Math.sin(Math.PI*clamp(impact*2)) : 0;
            const spin = q*(j%2?1:-1)*1.12;
            const tx = dst.x+sx+out(q)*far*Math.cos(a);
            const ty = dst.y+sy+out(q)*far*Math.sin(a)+size*(q*q*.35+.16*crush);
            obj.tint = impact<.14 ? white : j%3===0 ? accent : primary;
            const opacity = halves ? clamp((impact-.21)*10) : 1;
            pose(obj,tx,ty,1+.24*crush,elapsed>=0 ? opacity*(1-q*q) : 0,spin,1-.51*crush);
          });
          chips.forEach((chip,j)=>{
            const a=j*2.4+angle;
            const r=size*(.24+.82*out(scatter));
            chip.position.set(dst.x+r*Math.cos(a),dst.y+r*Math.sin(a)+size*scatter**2*.48);
            chip.rotation=a+scatter*2;
            chip.alpha=elapsed>=0 ? 1-scatter : 0;
          });
        };
      });
      // Calculate future screens from earlier removals, never from the post-turn board.
      removed.push(...step.targets);
      if (dragon) removed.push(step.origin);
      if (title) group.setChildIndex(title,group.children.length-1);
      const clock = {time:0};
      const draw = () => {
        const time=clock.time, u=clamp(time/cast), travel=clamp((time-cast)/flight);
        const after=clamp((time-hit)/tail);
        const charge=Math.sin(Math.PI*u);
        if (glyph && !glyph.destroyed) glyph.alpha=sourceAlpha*(.28+.72*out(travel));
        if ((meeting || dragon) && source && !source.destroyed) source.alpha=1-out(after*2.5);
        if (shade) shade.alpha=.60*out((time-.08)/.22)*(1-out((time-1.15)/.35));
        if (title) {
          title.alpha=small ? after : out((time-1.14)/.11)*(1-clamp((time-1.43)/.07));
          title.scale.set(small?1:1.26-.26*out((time-1.14)/.16));
        }
        if (palace) palace.alpha=.66*(1-travel);
        if (relay && opened) {
          const from=screen(opened);
          pose(relay,mix(from.x,src.x,out(u)),mix(from.y,src.y,out(u)),1.25,charge);
        }
        const float = small ? 0 : -size*.09*charge;
        pose(lift,src.x,src.y+float,1,split.length ? .23*charge : 1-travel);
        split.forEach((s,j)=>{
          let x=0,y=float,sx=1,sy=1,rot=0;
          let glow=false;
          if (meeting) {
            const side = j<4 ? -1 : 1;
            x=side*size*.29*Math.sin(Math.PI*clamp((clock.time-.38)/.32));
            sx=sy=1+.72*out((time-.48)/.22);
            glow=time>.15;
          } else if (base===P.CANNON) {
            if (j<4) { sx=sy=1-.34*u; glow=true; }
            else x=size*.10*charge;
          } else if (base===P.HORSE) {
            sy=1-.28*charge; y=size*.12*charge;
            glow=j>=6 && u>(j-6)*.18;
          } else if (base===P.ELEPHANT) {
            x=(j<4?-1:1)*size*.14*charge;
            sx=sy=1+.25*u;
          } else if (base===P.ADVISOR) {
            glow=j<2; x=j>=2 ? (j%2?-1:1)*size*.10*charge : 0;
          } else if (base===P.PAWN) {
            rot=-charge*.15; y=j>=5?size*.12*charge:float;
          } else if (base===P.CHARIOT) {
            sx=sy=1-.16*charge;
            glow=targets.some(p=>p.col===step.origin.col ? j===6 : j===0||j===5);
          }
          s.tint=glow ? (enemyIntercept ? CONFIG.COLORS.THREAT_LINE : white) : color;
          pose(s,src.x+x,src.y+y,sx,1-clamp(travel*3),rot,sy);
        });
        if (originPulse) {
          originPulse.alpha = .92 * (1 - clamp(travel * 1.4));
          originPulse.scale.set(1 + .25 * out(u));
        }
        breaks.forEach(mark=>mark.alpha=1-out(after*3));
        paths.forEach(drawPath=>drawPath(time));
        if (home && stage && !lean && !stage.destroyed) {
          const zoom = meeting ? .035*out(time/.68)*(1-out((time-1.14)/.36)) : 0;
          const kick = Math.sin(Math.PI*2*clamp((time-hit)/.096))*(finishing||meeting?4:hero?3:1.7);
          if (meeting) stage.scale.set(home.sx*(1+zoom),home.sy*(1+zoom));
          if (meeting || time>=hit) stage.position.set(home.x-src.x*zoom+kick,home.y-height*.5*zoom-kick*.6);
        }
      };
      tl.call(()=>{group.visible=true; if (!this.skipped) opts.onCast?.(index);},[],start);
      tl.to(clock,{time:duration,duration,ease:'none',onUpdate:draw,onComplete:()=>{group.visible=false;}},start);
      tl.call(()=>{if (!this.skipped) opts.onLaunch?.(index);},[],start+cast);
      tl.call(()=>{
        if (this.skipped) return;
        this.onStepClimax?.();
        opts.onHit?.(index);
      },[],start+hit);
      tl.call(()=>opts.onRemove?.(index,this.skipped),[],start+hit+tail*(meeting?.62:.47));
      start+=hit+(small ? tail : meeting ? tail : enemyIntercept ? Math.min(.09,tail*.45) : Math.min(.115,tail*.53));
    });
    if (!tl.duration()) { this.cleanup?.(); done(); return; }
    tl.play();
  }
}
