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
      const makeRadical = (k:string,id:number,tint=color) => {
        const tex = this.pool?.getRadicals(k)?.[id]?.texture;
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
      const split = meeting && !small && parts && this.pool?.getMask(key)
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
        const ux = dx / length, uy = dy / length;
        const resisted = step.resisted?.includes(target);
        const victim = remember(at(target));
        const enemyType = victim?.label as P;
        const ally = 'aid' in target && target.aid;
        const victimKey = (ally ? this.pool?.getPlayerKey(enemyType) : this.pool?.getEnemyKey(enemyType)) ?? '';
        const obstacle = enemyType===P.CITY || enemyType===P.STATUE;
        // One whole-character projectile travels to the farthest contact. Earlier targets
        // still get their own radical shatter as the projectile passes through them.
        const end = base === P.CANNON ? lastOnRay(step.origin, target, targets) : undefined;
        const pierced = end && !same(end, target);
        const contactTime = pierced && !small
          ? cast + flight * length / Math.hypot(screen(end).x - src.x, screen(end).y - src.y)
          : hit;
        const shot = pierced ? null : make(key);
        const shadow = pierced ? null : make(key,undefined,pigment===ink ? gold : ink);
        if (shot) group.setChildIndex(shot,group.children.length-1);
        const cannon = base===P.CANNON && !small && !pierced;
        const edge = cannon ? make(key,undefined,color===ink ? gold : ink) : null;
        if (edge && shot) group.setChildIndex(edge,group.getChildIndex(shot));
        const trail = !small && !pierced && !cannon && (rich || hero || rank>=2 || base===P.CHARIOT || base===P.ADVISOR)
          ? make(key,undefined,hero ? primary : accent) : null;
        const isMeetingAxis = meeting && !small && target===general;
        const king = isMeetingAxis ? make(victimKey,undefined,white) : null;
        const beam = isMeetingAxis ? group.addChild(new Graphics()) : null;
        if (beam) {
          const w = Math.max(8, size * .26);
          beam.rect(0, -w * .95, 1, w * 1.9).fill({ color: gold, alpha: .26 });
          beam.rect(0, -w * .48, 1, w * .96).fill({ color: gold, alpha: .78 });
          beam.rect(0, -w * .17, 1, w * .34).fill({ color: white, alpha: .96 });
          beam.position.set(src.x, src.y);
          beam.rotation = angle;
          beam.alpha = 0;
          group.setChildIndex(beam, shade ? 1 : 0);
        }
        const waves = isMeetingAxis ? [-1, 1].map(() => {
          const g = group.addChild(new Graphics());
          const w = Math.max(6, size * .22);
          g.rect(0, -w * .9, 1, w * 1.8).fill({ color: gold, alpha: .30 });
          g.rect(0, -w * .28, 1, w * .56).fill({ color: white, alpha: .85 });
          g.rotation = angle;
          g.alpha = 0;
          return g;
        }) : [];
        const shockRing = isMeetingAxis ? ring(size * .58, gold, 3.5) : null;
        if (shockRing) {
          shockRing.position.set(dst.x, dst.y);
          shockRing.alpha = 0;
        }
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
        // Victim explodes into 2-4 high-contrast Chinese radical/structural blocks with dark drop shadow.
        const victimHot = ally ? gold : 0xff5247;
        const victimWarm = ally ? white : 0xffe6a3;
        const shards = resisted || small ? [] : (this.pool?.getRadicals(victimKey)??[]).map((s,j)=>({
          shd:makeRadical(victimKey,j,ink),
          obj:makeRadical(victimKey,j,j%2===0 ? victimHot : victimWarm),
          x:(s.centroid.x-32)/64,
          y:(s.centroid.y-32)/64,
        }));
        for (const s of shards) {
          group.setChildIndex(s.shd, group.children.length - 1);
          group.setChildIndex(s.obj, group.children.length - 1);
        }
        const chips = !lean && !resisted ? Array.from({length:obstacle?6:rich?3:0},(_,j)=>
          group.addChild(new Graphics().poly([0,0,cell*(obstacle?.18:.08),-2,3,cell*(obstacle?.13:.05)])
            .fill(obstacle ? (j%2?0x857769:0xcbb69c) : j%2?secondary:accent))) : [];
        const legX = src.x+(Math.abs(target.col-step.origin.col)===2?dx/2:0);
        const legY = src.y+(Math.abs(target.row-step.origin.row)===2?dy/2:0);
        const initialY = bridge?.y ?? 0;
        if (bridge) platforms.set(bridge,initialY);
        const stagger = base===P.HORSE && targets.length>2 ? Math.floor(i/2)*.045 : 0;
        const heavy = base===P.ELEPHANT || base===P.HORSE;
        return (time:number) => {
          const t = clamp(((time-cast)/flight-stagger)/(1-stagger));
          const elapsed = time-contactTime;
          const impact = clamp(elapsed/tail);
          const scatter = clamp((impact-(meeting?.05:.04))/(meeting?.75:.96));
          const recoil = elapsed>=0 && !resisted ? clamp(impact/.22) : 0;
          const flightFade = small ? out(t) : out(t*5);
          const fade = flightFade * (resisted ? (1-clamp(impact*2.5)) : elapsed>=0 ? (1-recoil) : 1);
          const bridgePulse = Math.max(0,1-Math.abs(t-fraction)*screenStep*.95);
          if (bridge && !bridge.destroyed && !small) bridge.y=initialY+bridgePulse*cell*.055;
          if (marker) {
            marker.position.set(base===P.HORSE ? legX : src.x+dx*fraction,base===P.HORSE ? legY : src.y+dy*fraction);
            marker.alpha = (bridge ? .25+.75*bridgePulse : .8)*(1-clamp(impact*3));
            marker.scale.set(1+.12*bridgePulse);
          }
          if (beam && king) {
            const shoot = out((time - .20) / .24);
            const swell = out((time - .44) / Math.max(.08, hit - .44));
            const fadeOut = 1 - out(impact * 1.65);
            const beamWidth = .34 + 1.38 * swell + .45 * Math.sin(Math.PI * clamp(impact * 2.2));
            beam.scale.set(Math.max(1, length * shoot), beamWidth);
            beam.alpha = shoot * fadeOut;
            pose(king, dst.x, dst.y, 1 + .24 * swell, out((time - .16) / .16) * (1 - clamp(impact * 2.8)));
            if (elapsed >= 0) {
              const wProg = out(clamp(elapsed / (tail * .78)));
              const wFade = (1 - wProg) * (1 - wProg * .35);
              const nx = -uy, ny = ux;
              const maxOffset = cell * 1.35;
              waves.forEach((wg, wi) => {
                const side = wi === 0 ? -1 : 1;
                const off = side * maxOffset * wProg;
                wg.position.set(src.x + nx * off, src.y + ny * off);
                wg.scale.set(length, 1.15 - .55 * wProg);
                wg.alpha = wFade * .92;
              });
              if (shockRing) {
                shockRing.scale.set(.85 + 2.4 * wProg);
                shockRing.alpha = wFade * .95;
              }
            } else {
              waves.forEach((wg) => { wg.alpha = 0; });
              if (shockRing) shockRing.alpha = 0;
            }
          }
          if (!shot || !shadow || time<cast) {
            if (shot) shot.alpha=0;
            if (shadow) shadow.alpha=0;
            if (edge) edge.alpha=0;
            if (trail) trail.alpha=0;
          } else {
            let x=src.x+dx*t, y=src.y+dy*t;
            let scale=meeting?1.72:targets.length>4?.86:hero?1.32:1.14;
            let sy=scale, rot=0;
            if (small) { x=dst.x; y=dst.y; scale=sy=1; }
            else if (base===P.CHARIOT) {
              const p = out(t);
              x = src.x + dx*p; y = src.y + dy*p;
              const surge = Math.sin(Math.PI*p);
              const upright = Math.abs(dx) < Math.abs(dy);
              scale *= (1 + .22*surge) * (upright ? .94 : 1.12);
              sy *= (1 + .22*surge) * (upright ? 1.12 : .94);
            } else if (base===P.ADVISOR) {
              const p = out(t);
              x = src.x + dx*p; y = src.y + dy*p;
              const surge = Math.sin(Math.PI*p);
              scale = sy = scale * (1 + .18*surge);
              rot = .16 * Math.sign(dx || 1) * surge;
            } else if (base===P.CANNON) {
              const h = Math.sin(Math.PI*.5*(t<fraction ? t/fraction : (1-t)/(1-fraction)));
              const lift = cell*h;
              pose(shadow,x+.27*lift,y+.42*lift,cell*(.62-.09*h)/size,fade*(.65-.16*h));
              y-=.15*lift;
              scale=cell*(.78+.48*h)/size;
              sy=scale*(1-.08*h);
            } else if (base===P.HORSE) {
              const jump = Math.sin(Math.PI*t);
              const stride = clamp((t-.30)/.62);
              x=mix(src.x,legX,out(t/.57))+stride*(dst.x-legX);
              y=mix(src.y,legY,out(t/.57))+stride*(dst.y-legY)-jump*cell*.58;
              scale*=1+.36*jump; sy=scale*(1+.14*jump);
              rot=.14*Math.sign(dx || 1)*jump;
            } else if (base===P.ELEPHANT) {
              const arc = Math.sin(Math.PI*t);
              y-=cell*.56*arc;
              scale=sy=(hero?1.55:1.22)+.55*arc;
            } else if (base===P.PAWN) {
              const p = out(t);
              x = src.x + dx*p; y = src.y + dy*p;
              scale = sy = (hero ? 1.32 : 1.16) + .18*Math.sin(Math.PI*p);
              rot = dx ? Math.sign(dx)*.22*(1-p*.4) : -.08*(1-p);
              if (hero) y-=cell*.22*Math.sin(t*Math.PI*2);
            } else if (dragon) {
              const wave = Math.sin(Math.PI*t);
              const sway = wave * cell * .26 * Math.sin(t * Math.PI * 2);
              x += -uy * sway;
              y += ux * sway;
              scale = sy = 1.24 + .38 * wave;
            } else if (meeting) {
              x=src.x+dx*t*t; y=src.y+dy*t*t;
            } else if (base===P.GENERAL) {
              const p = out(t);
              x = src.x + dx*p; y = src.y + dy*p;
              scale = sy = 1.22 + .24 * Math.sin(Math.PI*p);
            }
            if (resisted) {
              x-=dx*.18*impact; y-=dy*.18*impact; rot+=impact*.8;
            } else if (elapsed>=0 && !small) {
              // Crisp slight recoil ("微微回弹") on contact before fading out.
              const bounce = Math.sin(Math.PI * recoil);
              x -= ux * size * .18 * bounce;
              y -= uy * size * .18 * bounce;
              const pop = 1 + .14 * (1 - recoil);
              scale *= pop;
              sy *= pop;
            }
            if (edge) pose(edge,x+cell*.012,y+cell*.028,scale,fade*.85,rot,sy);
            else if (base!==P.CANNON) pose(shadow,x+1.5,y+2,scale,fade*.58,rot,sy);
            if (trail) {
              const trailFade = elapsed>=0 ? 0 : fade*(hero||rank>1?.52:.34);
              pose(trail,x-ux*size*.38,y-uy*size*.38,scale*.94,trailFade,rot,sy*.94);
            }
            pose(shot,x,y,scale,fade,rot,sy);
            shot.tint = elapsed>=0 ? white : color;
          }
          burst.alpha = small ? (elapsed>=0 ? 1-impact : 0) : (elapsed>=0 ? 1-out(impact) : 0);
          burst.scale.set(.74+out(impact)*(resisted?.35:1.05));
          if (cracks) cracks.alpha=elapsed>=0 ? 1-scatter : 0;
          if (victim && !victim.destroyed && !resisted && elapsed>=0) {
            victim.alpha = 1-clamp(impact*(obstacle?2.4:6));
          }
          shards.forEach(({shd,obj,x,y},j)=>{
            const q = clamp(scatter*(meeting?1.25:1)-(meeting?j*.035:0));
            const spreadLen = Math.hypot(x, y) || 1;
            const nx = (x / spreadLen) * .78 + ux * .22;
            const ny = (y / spreadLen) * .78 + uy * .22;
            const nLen = Math.hypot(nx, ny) || 1;
            const far = size * (1.22 + .24 * (j % 3)) * (base === P.CANNON || meeting ? 1.22 : 1.0);
            const crush = heavy ? Math.sin(Math.PI * clamp(impact * 2.8)) : 0;
            const spin = out(q) * (j % 2 ? 1 : -1) * .72;
            const tx = dst.x + out(q) * far * (nx / nLen);
            const ty = dst.y + out(q) * far * (ny / nLen) + size * (q * q * .34 + .10 * crush);
            const rScale = (1.34 - .24 * q) * (1 + .14 * crush);
            const rSy = (1.34 - .24 * q) * (1 - .26 * crush);
            // Hold full opacity for first 58% of shatter so every radical is unmistakable, then fade smoothly.
            const alpha = elapsed >= 0 ? (q < .58 ? 1 : 1 - Math.pow((q - .58) / .42, 1.4)) : 0;
            obj.tint = impact < .10 ? white : j % 2 === 0 ? victimHot : victimWarm;
            pose(shd, tx + 2.5, ty + 3.5, rScale * 1.04, alpha * .82, spin, rSy * 1.04);
            pose(obj, tx, ty, rScale, alpha, spin, rSy);
          });
          chips.forEach((chip,j)=>{
            const a=j*2.4+angle;
            const r=size*(.24+.78*out(scatter));
            chip.position.set(dst.x+r*Math.cos(a),dst.y+r*Math.sin(a)+size*scatter**2*.42);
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
        const chargeScale = small ? 1 : (u < .45 ? 1 - .14 * Math.sin(Math.PI * u / .45) : 1 + .18 * out((u - .45) / .55));
        pose(lift,src.x,src.y+float,chargeScale,split.length ? .23*charge : (1-clamp(travel*3)));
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
          const zoom = meeting ? .042*out(time/.66)*(1-out((time-1.12)/.36)) : 0;
          let kickX = 0, kickY = 0;
          if (meeting && time >= hit) {
            const sProg = clamp((time - hit) / .28);
            const decay = (1 - sProg) * (1 - sProg);
            kickX = Math.sin(sProg * Math.PI * 7.5) * 9.5 * decay;
            kickY = Math.cos(sProg * Math.PI * 6.0) * 6.5 * decay;
          } else if (time >= hit) {
            const kick = Math.sin(Math.PI*2*clamp((time-hit)/.096))*(finishing?4:hero?3:1.7);
            kickX = kick;
            kickY = -kick * .6;
          }
          if (meeting) stage.scale.set(home.sx*(1+zoom),home.sy*(1+zoom));
          if (meeting || time>=hit) stage.position.set(home.x-src.x*zoom+kickX,home.y-height*.5*zoom+kickY);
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
      tl.call(()=>opts.onRemove?.(index,this.skipped),[],start+hit+tail*(meeting?.55:.28));
      start+=hit+(small ? tail : meeting ? tail : enemyIntercept ? Math.min(.22,tail*.48) : Math.min(.38,Math.max(.30,tail*.72)));
    });
    if (!tl.duration()) { this.cleanup?.(); done(); return; }
    tl.play();
  }
}
