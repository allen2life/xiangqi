import { Container, Graphics, Text, Sprite, type Texture } from 'pixi.js';
import gsap from 'gsap';
import { CONFIG } from '../config';
import { lastOnRay, logicalToScreen } from '../utils/coord';
import { Layout } from '../ui/Layout';
import { PieceType, type Point } from '../core/types';
import { renderNow } from '../utils/renderLoop';
import { getPieceIconTexture } from './PieceRenderer';

export enum IntersectionState {
  NONE,
  IDLE_DOT,
  FORBIDDEN,
  VALID_PLACEMENT,
  SKILL_TARGET,
  HOVER,
  ELIMINATING,
}

export interface PreviewTargetMarker {
  col: number;
  row: number;
  kind: 'kill' | 'shield' | 'ally';
}

const PREVIEW_KEY = '__preview__';
type CannonPath = {x:number; y:number; dx:number; dy:number; peak:number};

/**
 * Unified cross-point state manager.
 *
 * Layer split:
 *   belowContainer (idle dots, forbidden zones) → below pieces
 *   container (valid placements, skill ranges, hover, eliminating) → above pieces
 */
export class IntersectionRenderer {
  /** Above-piece elements: valid placements, skill ranges, hover, eliminating. */
  readonly container = new Container();
  /** Below-piece elements: idle dots, forbidden zones. */
  readonly belowContainer = new Container();

  private idleGfx = new Graphics();
  private forbiddenGfx = new Graphics();
  private validGfx = new Graphics();
  private formationDangerGfx = new Graphics();
  private enemyThreatGfx = new Graphics();
  private threatSourceGfx = new Graphics();
  private skillGfx = new Graphics();
  private previewMarkerGfx = new Graphics();
  private hoverGfx = new Graphics();
  private reticleGfx = new Graphics();
  private previewBadge = new Container();
  private previewOrder = new Container();
  private cannonLayer = new Container();
  private stopCannonPreview?: () => void;
  private aimPiece = new Sprite();
  private previewKey = '';
  private hiddenBadges: Container[] = [];

  hasPreview(key:string) { return key===this.previewKey; }

  setAim(key:string, texture:Texture|undefined, p:Point, badges:Container[]) {
    this.previewKey=key;
    this.hiddenBadges=badges;
    for (const badge of badges) badge.visible=false;
    if (!texture) return;
    const {x,y}=logicalToScreen(p.col,p.row);
    this.aimPiece.texture=texture;
    this.aimPiece.anchor.set(.5);
    this.aimPiece.position.set(x,y);
    this.aimPiece.scale.set((Layout.pieceRadius*2-3)/64);
    this.aimPiece.visible=true;
  }
  private eliminatingLayer = new Container();

  private pulseTween: gsap.core.Tween | null = null;
  private flashTween: gsap.core.Tween | null = null;

  // ── 咬合锁定与磁吸动效状态 ──────────────────────────────────────
  private wasLocked = false;
  private snapScale = { value: 1.0 };
  private snapFlash = { alpha: 0, r: 0 };
  private lastReticleKey: string | null = null;

  // ── Skill range accumulation (reference-counted) ──────────────

  private skillRangeMap = new Map<string, Point[]>();
  private pointRefCount = new Map<string, number>();

  constructor() {
    this.aimPiece.visible=false;
    // Below-piece layer (forbidden zones rendered under enemy pieces)
    this.belowContainer.addChild(this.idleGfx, this.forbiddenGfx);
    // Above-piece layer
    this.container.addChild(
      this.validGfx,
      this.formationDangerGfx,
      this.enemyThreatGfx,
      this.skillGfx,
      this.previewMarkerGfx,
      this.threatSourceGfx,
      this.previewOrder,
      this.hoverGfx,
      this.eliminatingLayer,
      this.reticleGfx,
      this.aimPiece,
      this.cannonLayer,
      this.previewBadge,
    );
  }

  /** Pre-draw a subtle idle dot at every board intersection. */
  renderAllIntersections(_cols: number, _rows: number): void {
    // No-op: the original does not render idle dots on intersections.
    this.idleGfx.clear();
  }

  // ── Hover ──────────────────────────────────────────────────────

  /** Show gold dot + glow at one intersection. */
  showHover(col: number, row: number): void {
    const pos = logicalToScreen(col, row);
    this.hoverGfx.clear();
    this.hoverGfx.circle(pos.x, pos.y, 5)
      .fill({ color: 0xffd700 });
    this.hoverGfx.circle(pos.x, pos.y, 14)
      .fill({ color: 0xffd700, alpha: 0.12 });
  }

  clearHover(): void {
    this.hoverGfx.clear();
  }

  // ── Mobile Touch Reticle & Preview ────────────────────────────

  /** Show targeting reticle at (col, row) + floating indicator above touch point (touchX, touchY). */
  showReticle(
    col: number,
    row: number,
    touchX: number,
    touchY: number,
    isValid: boolean,
    isLocked: boolean = true,
    isTouch: boolean = false
  ): void {
    const pos = logicalToScreen(col, row);
    this.reticleGfx.clear();

    const color = isValid ? 0xffea55 : 0xef5350;
    const r = Layout.pieceRadius || 24;
    const targetKey = `${col},${row}`;

    // ── 咬合锁定瞬间的猛烈收缩动效 ──
    if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches && isLocked && (!this.wasLocked || this.lastReticleKey !== targetKey)) {
      this.snapScale.value = 1.12;
      gsap.killTweensOf(this.snapScale);
      gsap.to(this.snapScale, {
        value: 1.0,
        duration: 0.15,
        ease: 'back.out(3.5)',
        onUpdate: () => renderNow(),
      });

      this.snapFlash.alpha = 0.9;
      this.snapFlash.r = r * 0.7;
      gsap.killTweensOf(this.snapFlash);
      gsap.to(this.snapFlash, {
        alpha: 0,
        r: r * 1.5,
        duration: 0.22,
        ease: 'power2.out',
        onUpdate: () => renderNow(),
      });
    }
    this.wasLocked = isLocked;
    this.lastReticleKey = targetKey;

    // ── 1. 磁吸拉扯感：在吸附预备区（未强锁）绘制强烈的牵引光线与拉伸位移 ──
    const distToCenter = Math.hypot(touchX - pos.x, touchY - pos.y);
    let cx = pos.x;
    let cy = pos.y;

    if (!isLocked) {
      // 明显向鼠标/手指拉扯（最大拉出 10px）
      const pullFactor = Math.min(10, distToCenter * 0.28);
      const angle = Math.atan2(touchY - pos.y, touchX - pos.x);
      cx = pos.x + Math.cos(angle) * pullFactor;
      cy = pos.y + Math.sin(angle) * pullFactor;

      // 磁吸牵引光线：连接光标与交叉点，营造吸力线
      this.reticleGfx.moveTo(touchX, touchY).lineTo(pos.x, pos.y);
      this.reticleGfx.stroke({ width: 2.5, color: 0xffd700, alpha: 0.55 });
      // 光标处的磁力光环
      this.reticleGfx.circle(touchX, touchY, 6)
        .stroke({ width: 2.0, color: 0xffd700, alpha: 0.85 });
    }

    // ── 2. 四角直角瞄准框（高对比度，确保一眼看清） ──
    const baseOffset = isLocked ? r + 2 : r + 5;
    const offset = baseOffset * this.snapScale.value;
    const bracketSize = Math.max(8, r * 0.42) * this.snapScale.value;

    const drawCorners = () => {
      // Top-Left
      this.reticleGfx.moveTo(cx - offset, cy - offset + bracketSize)
        .lineTo(cx - offset, cy - offset)
        .lineTo(cx - offset + bracketSize, cy - offset);
      // Top-Right
      this.reticleGfx.moveTo(cx + offset - bracketSize, cy - offset)
        .lineTo(cx + offset, cy - offset)
        .lineTo(cx + offset, cy - offset + bracketSize);
      // Bottom-Left
      this.reticleGfx.moveTo(cx - offset, cy + offset - bracketSize)
        .lineTo(cx - offset, cy + offset)
        .lineTo(cx - offset + bracketSize, cy + offset);
      // Bottom-Right
      this.reticleGfx.moveTo(cx + offset - bracketSize, cy + offset)
        .lineTo(cx + offset, cy + offset)
        .lineTo(cx + offset, cy + offset - bracketSize);
    };

    // 底层深色轮廓（抗背景底色干扰）
    drawCorners();
    this.reticleGfx.stroke({ width: isLocked ? 5.5 : 4.0, color: 0x0a101d, alpha: 0.85 });

    // 顶层鲜明亮色
    drawCorners();
    this.reticleGfx.stroke({
      width: isLocked ? 3.5 : 2.2,
      color: isLocked ? color : 0xffaa00,
      alpha: isLocked ? 1.0 : 0.7,
    });

    // 咬合锁定瞬间的炸裂高亮冲击环
    if (this.snapFlash.alpha > 0.02) {
      this.reticleGfx.circle(pos.x, pos.y, this.snapFlash.r)
        .stroke({ width: 3.0, color: 0xffffff, alpha: this.snapFlash.alpha });
    }

    // Keep the actual character under the reticle, leaving adjacent screens visible.
    this.reticleGfx.circle(pos.x,pos.y,r)
      .fill({color:isValid ? 0x922d1e : 0x632a23,alpha:isValid ? .88 : .42})
      .stroke({color,width:isTouch ? 2.5 : 1.8,alpha:.94});
  }

  clearReticle(): void {
    this.wasLocked = false;
    this.lastReticleKey = null;
    this.reticleGfx.clear();
    this.clearPreviewMarkers();
  }

  /** 绘制实时预览标记（必杀红准星 / 免疫青盾 / 误伤橙叉）与落点顶部悬浮总结徽章 */
  showPreviewMarkers(
    originCol: number,
    originRow: number,
    markers: PreviewTargetMarker[],
    summaryText: string,
    badgeColor: number,
  ): void {
    this.clearPreviewMarkers();
    const r = Math.max(16, (Layout.pieceRadius || 22) + 2);

    for (const m of markers) {
      const pos = logicalToScreen(m.col, m.row);
      if (m.kind === 'kill') {
        this.previewMarkerGfx.circle(pos.x, pos.y, r + 2)
          .stroke({ width: 3, color: 0xff4757, alpha: 0.95 });
        this.previewMarkerGfx.circle(pos.x, pos.y, r - 4)
          .fill({ color: 0xff4757, alpha: 0.22 });
        const arm = 7;
        const tick = r + 5;
        this.previewMarkerGfx
          .moveTo(pos.x - tick, pos.y).lineTo(pos.x - tick + arm, pos.y)
          .moveTo(pos.x + tick - arm, pos.y).lineTo(pos.x + tick, pos.y)
          .moveTo(pos.x, pos.y - tick).lineTo(pos.x, pos.y - tick + arm)
          .moveTo(pos.x, pos.y + tick - arm).lineTo(pos.x, pos.y + tick)
          .stroke({ width: 2.5, color: 0xffe28a, alpha: 0.95 });
      } else if (m.kind === 'shield') {
        this.previewMarkerGfx.circle(pos.x, pos.y, r + 2)
          .stroke({ width: 2.5, color: 0x00d2d3, alpha: 0.9 });
        this.previewMarkerGfx.circle(pos.x, pos.y, r - 3)
          .stroke({ width: 1.5, color: 0x9ef7f7, alpha: 0.7 });
      } else {
        // ally risk
        const d = r * 0.55;
        this.previewMarkerGfx.circle(pos.x, pos.y, r + 2)
          .stroke({ width: 2.5, color: 0xff6b35, alpha: 0.9 });
        this.previewMarkerGfx
          .moveTo(pos.x - d, pos.y - d).lineTo(pos.x + d, pos.y + d)
          .moveTo(pos.x + d, pos.y - d).lineTo(pos.x - d, pos.y + d)
          .stroke({ width: 3, color: 0xff6b35, alpha: 0.95 });
      }
    }

    if (summaryText) {
      const originPos = logicalToScreen(originCol, originRow);
      const txt = new Text({
        text: summaryText,
        style: {
          fontSize: 12,
          fontWeight: '700',
          fill: 0xffffff,
          fontFamily: 'Arial, sans-serif',
        },
      });
      txt.anchor.set(0.5);
      const padX = 10;
      const w = Math.max(54, txt.width + padX * 2);
      const h = 24;
      const pill = new Graphics();
      pill.roundRect(-w / 2, -h / 2, w, h, 12)
        .fill({ color: 0x0f1624, alpha: 0.92 })
        .stroke({ width: 1.8, color: badgeColor, alpha: 0.95 });
      this.previewBadge.addChild(pill, txt);
      const clampedX = Math.max(w / 2 + 8, Math.min((Layout.screenWidth || 400) - w / 2 - 8, originPos.x));
      const clampedY = Math.max(66, Layout.boardOrigin.y - Layout.pieceRadius - 17);
      this.previewBadge.x = clampedX;
      this.previewBadge.y = clampedY;
    }
  }

  private animateCannons(paths: CannonPath[], texture:Texture) {
    const layer = this.cannonLayer;
    const cell = Layout.cellSize;
    const flights = paths.map(path => {
      const shadow = new Sprite(texture);
      // A narrow dark edge keeps the gold strokes readable on the wood board.
      const edge = new Sprite(texture);
      const glyph = new Sprite(texture);
      shadow.anchor.set(.5);
      edge.anchor.set(.5);
      edge.tint = 0x341a09;
      glyph.anchor.set(.5);
      shadow.tint = 0x100e0a;
      layer.addChild(shadow);
      return { ...path, shadow, edge, glyph };
    });
    for (const f of flights) layer.addChild(f.edge, f.glyph);
    layer.visible = false;
    let start = performance.now();
    let pause = 0;
    let last = -Infinity;
    let frame = 0;
    const draw = (now:number) => {
      const elapsed = Math.max(0, now - start);
      const t = elapsed / 1050;
      if (t >= 1) {
        if (layer.visible) {
          layer.visible = false;
          renderNow();
        }
        pause = window.setTimeout(() => {
          start = performance.now();
          last = -Infinity;
          frame = requestAnimationFrame(draw);
        }, 490);
        return;
      }
      frame = requestAnimationFrame(draw);
      // Cap full-board redraws during a long hover.
      const tick = Math.floor(elapsed * 30 / 1000);
      if (tick === last) return;
      last = tick;
      layer.visible = true;
      for (const {x,y,dx,dy,peak,shadow,edge,glyph} of flights) {
        const h = Math.sin(Math.PI * .5 * (t < peak ? t / peak : (1-t) / (1-peak)));
        const px = x + dx*t, py = y + dy*t;
        const alpha = Math.min(1, t / Math.min(.22, peak), (1-t) / Math.min(.16, 1-peak));
        const lift = cell*h;
        shadow.position.set(px + .27*lift, py + .42*lift);
        shadow.scale.set(cell*(.62-.09*h)/texture.width);
        shadow.alpha = alpha*(.65-.16*h);
        glyph.position.set(px, py - .15*lift);
        const scale = cell*(.37+.69*h)/texture.width;
        glyph.scale.set(scale, scale*(1-.09*h));
        glyph.skew.x = -.09*Math.sign(dx)*h;
        glyph.alpha = alpha;
        edge.position.set(glyph.x + cell*.012, glyph.y + cell*.028);
        edge.scale.copyFrom(glyph.scale);
        edge.skew.x = glyph.skew.x;
        edge.alpha = .82*alpha;
      }
      renderNow();
    };
    frame = requestAnimationFrame(draw);
    this.stopCannonPreview = () => {
      clearTimeout(pause);
      cancelAnimationFrame(frame);
      for (const sprite of layer.removeChildren()) sprite.destroy();
    };
  }

  /** Draw only routes confirmed by the engine. Update occupancy between waves. */
  showRoutes(origin:Point, type:PieceType, range:Point[],
    hits:(Point & {step:number; origin?:Point; meeting?:boolean})[],
    board:{cols:number;rows:number}, lookup:(p:Point)=>PieceType|undefined, formation:boolean) {
    const g=this.previewMarkerGfx;
    const pos=(p:Point)=>logicalToScreen(p.col,p.row);
    const same=(a:Point,b:Point)=>a.col===b.col && a.row===b.row;
    const occupied=(p:Point,step:number)=>!hits.some(h=>h.step<step && same(h,p)) &&
      (same(p,origin) || !!lookup(p));
    const r=Layout.pieceRadius;
    const traced=new Set<string>();
    const flights: CannonPath[] = [];
    const cannon = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      ? undefined : getPieceIconTexture(PieceType.CANNON,true);
    const route=(from:Point,to:Point,kind:PieceType,step:number,meeting=false)=>{
      if (kind===PieceType.CANNON) {
        // Keep every capture marker, but trace just one shot per direction.
        const contacts = hits.filter(h => h.origin && same(h.origin,from));
        const end = lastOnRay(from,to,contacts);
        if (end) {
          if (end.step !== step || !same(end,to)) return;
        } else if (same(from,origin)) {
          const edge = lastOnRay(from,to,range);
          if (edge && !same(edge,to)) return;
        }
      }
      const key=[from.col,from.row,to.col,to.row,step].join();
      if (traced.has(key)) return;
      traced.add(key);
      const a=pos(from), b=pos(to), dx=to.col-from.col,dy=to.row-from.row;
      const indirect=!same(from,origin);
      const color=meeting?0xffefae:indirect?0x93f3e4:0xffd365;
      const w=meeting?3:1.8;
      const mark=(p:Point,platform=false)=>{
        const c=pos(p);
        if (platform) {
          g.circle(c.x,c.y,r+2).stroke({color,width:2.2,alpha:0.95});
          g.circle(c.x,c.y,r+6).stroke({color,width:1.1,alpha:0.45});
        } else {
          g.circle(c.x,c.y,4).stroke({color,width:2});
        }
      };
      if (kind===PieceType.CANNON) {
        const dist=Math.max(Math.abs(dx),Math.abs(dy));
        for(let i=1;i<dist;i++) {
          const p={col:from.col+Math.sign(dx)*i,row:from.row+Math.sign(dy)*i};
          if (!occupied(p,step)) continue;
          mark(p,true);
          if (cannon) {
            flights.push({x:a.x,y:a.y,dx:b.x-a.x,dy:b.y-a.y,peak:i/dist});
            return;
          }
          break;
        }
      }
      if(kind===PieceType.HORSE) mark({col:from.col+Math.trunc(dx/2),row:from.row+Math.trunc(dy/2)});
      if(kind===PieceType.ELEPHANT) mark({col:from.col+dx/2,row:from.row+dy/2});
      const n=Math.max(3,Math.ceil(Math.hypot(b.x-a.x,b.y-a.y)/6));
      g.moveTo(a.x,a.y);
      for(let j=1;j<=n;j++) {
        const t=j/n;
        const x=a.x+(b.x-a.x)*t, y=a.y+(b.y-a.y)*t;
        if(indirect && j%2===0) g.moveTo(x,y); else g.lineTo(x,y);
      }
      g.stroke({width:w,color,alpha:.84});
    };
    const numbered=new Set<number>();
    for (const h of hits) {
      if(!h.origin) continue;
      const kind=same(h.origin,origin) ? type : lookup(h.origin);
      if(!kind) continue;
      route(h.origin,h,kind,h.step,h.meeting);
      if (!numbered.has(h.step) && (hits.some(p=>p.step!==h.step)||!same(h.origin,origin))) {
        numbered.add(h.step);
        const a=pos(h.origin);
        const txt=new Text({text:String(h.step+1),style:{fontSize:12,fontWeight:'bold',fill:0xffedaa}});
        txt.anchor.set(.5);
        txt.position.set(a.x+r*.68,a.y-r*.68);
        g.circle(txt.x,txt.y,9).fill(0x211714).stroke({width:1,color:0xffd365});
        this.previewOrder.addChild(txt);
      }
    }
    if (type===PieceType.GENERAL || type===PieceType.ADVISOR) {
      const mid=Math.floor(board.cols/2);
      const a=logicalToScreen(mid-1,board.rows-3), b=logicalToScreen(mid+1,board.rows-1);
      g.rect(a.x,a.y,b.x-a.x,b.y-a.y).stroke({color:0xffda83,width:1.5,alpha:.8});
    }
    if (type===PieceType.HORSE || type===PieceType.ELEPHANT) {
      for (const [x,y] of [[1,1],[-1,1],[1,-1],[-1,-1]]) {
        const horse=type===PieceType.HORSE;
        const dc=horse?(y===1?x:0):x, dr=horse?(y===1?0:x):y;
        const mid={col:origin.col+dc,row:origin.row+dr};
        const end={col:origin.col+2*dc,row:origin.row+2*dr};
        if(end.col<0||end.col>=board.cols||end.row<0||end.row>=board.rows ||
            (!horse && formation && (origin.row<5 || end.row<5))) continue;
        if(!occupied(mid,0)) continue;
        const a=pos(mid), b=pos(origin);
        const willClear = hits.some(p=>same(p,mid));
        const blockColor = willClear ? 0x93f3e4 : 0xff5252;
        // Dashed stop-line from origin to blocking piece + ring around blocker
        const segs = 4;
        for (let s = 0; s < segs; s += 2) {
          const t0 = s / segs, t1 = Math.min(1, (s + 1) / segs);
          g.moveTo(b.x + (a.x - b.x) * t0, b.y + (a.y - b.y) * t0)
            .lineTo(b.x + (a.x - b.x) * t1, b.y + (a.y - b.y) * t1)
            .stroke({ width: 2.2, color: blockColor, alpha: 0.85 });
        }
        g.circle(a.x, a.y, r + 2.5).stroke({ width: 2.2, color: blockColor, alpha: 0.9 });
        // Crisp circular X badge halfway between origin and blocking piece
        const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
        g.circle(cx, cy, 7.5).fill({ color: 0x1b1114, alpha: 0.92 }).stroke({ width: 1.6, color: blockColor });
        g.moveTo(cx - 3.2, cy - 3.2).lineTo(cx + 3.2, cy + 3.2)
          .moveTo(cx + 3.2, cy - 3.2).lineTo(cx - 3.2, cy + 3.2)
          .stroke({ width: 2, color: blockColor });
      }
    }
    // Show potential paths even on setup moves without a victim.
    for(const p of range) {
      if (hits.some(h=>h.origin && same(h.origin,origin) && same(h,p))) continue;
      if (type===PieceType.CANNON || type===PieceType.CHARIOT) {
        const dc=Math.sign(p.col-origin.col),dr=Math.sign(p.row-origin.row);
        if (range.some(q=>q.col===p.col+dc && q.row===p.row+dr)) continue;
      } else if (![PieceType.PAWN,PieceType.ADVISOR,PieceType.GENERAL,PieceType.HORSE,PieceType.ELEPHANT].includes(type)) continue;
      route(origin,p,type,0);
    }
    if (cannon && flights.length) this.animateCannons(flights,cannon);
  }

  /** Draw cyan shield-tether lines from alive Royal Guard(s) to a shielded General. */
  showShieldTethers(general: Point, guards: Point[]): void {
    if (!guards.length) return;
    const g = this.previewMarkerGfx;
    const target = logicalToScreen(general.col, general.row);
    const r = Math.max(15, (Layout.pieceRadius || 20) + 2);
    const color = 0x00e5ff;

    for (const guard of guards) {
      const from = logicalToScreen(guard.col, guard.row);
      // Highlight the Royal Guard powering the shield
      g.circle(from.x, from.y, r + 2)
        .fill({ color, alpha: 0.14 })
        .stroke({ width: 2.2, color, alpha: 0.95 });
      const dx = target.x - from.x;
      const dy = target.y - from.y;
      const dist = Math.hypot(dx, dy);
      if (dist <= 8) continue;
      const ux = dx / dist;
      const uy = dy / dist;
      const startX = from.x + ux * (r * 0.75);
      const startY = from.y + uy * (r * 0.75);
      const endX = target.x - ux * (r * 0.75);
      const endY = target.y - uy * (r * 0.75);
      const span = Math.hypot(endX - startX, endY - startY);
      const dashLen = 7;
      const gapLen = 5;
      let d = 0;
      while (d < span) {
        const dEnd = Math.min(d + dashLen, span);
        g.moveTo(startX + ux * d, startY + uy * d)
          .lineTo(startX + ux * dEnd, startY + uy * dEnd)
          .stroke({ width: 2.2, color, alpha: 0.92 });
        d += dashLen + gapLen;
      }
    }
  }

  clearPreviewMarkers(): void {
    this.stopCannonPreview?.();
    this.stopCannonPreview = undefined;
    this.previewKey='';
    this.aimPiece.visible=false;
    for (const badge of this.hiddenBadges) if (!badge.destroyed) badge.visible=true;
    this.hiddenBadges=[];
    for (const child of this.previewOrder.removeChildren()) child.destroy();
    this.previewMarkerGfx.clear();
    this.threatSourceGfx.clear();
    while (this.previewBadge.children.length > 0) {
      const child = this.previewBadge.children[0];
      child.removeFromParent();
      child.destroy();
    }
  }

  /** Show restrained pale-red danger halos on legal points threatened by enemies (PLACE_PIECE only). */
  showFormationDangerPoints(points: Point[]): void {
    this.formationDangerGfx.clear();
    const outerR = Math.max(12, (Layout.pieceRadius || 20) * 0.56);
    for (const p of points) {
      const pos = logicalToScreen(p.col, p.row);
      this.formationDangerGfx.circle(pos.x, pos.y, outerR)
        .fill({ color: CONFIG.COLORS.THREAT_LINE, alpha: 0.12 })
        .stroke({ width: 1.6, color: CONFIG.COLORS.DANGER_PREVIEW, alpha: CONFIG.ALPHA.DANGER_PREVIEW + 0.25 });
    }
  }

  /** Highlight all enemy intercepts and their attack lines during hover/drag preview. */
  showThreatSources(
    intercepts: { col: number; row: number; attackerCol: number; attackerRow: number; attackerType?: PieceType; step?: number }[],
    lookup?: (p: Point) => PieceType | undefined,
    hits: (Point & { step: number })[] = [],
  ): void {
    this.threatSourceGfx.clear();
    if (!intercepts.length) return;
    const r = Math.max(16, (Layout.pieceRadius || 20) + 2);

    for (const intercept of intercepts) {
      const from = logicalToScreen(intercept.attackerCol, intercept.attackerRow);
      const to = logicalToScreen(intercept.col, intercept.row);

      // Highlight intercepting enemy source
      this.threatSourceGfx.circle(from.x, from.y, r + 3)
        .fill({ color: CONFIG.COLORS.THREAT_LINE, alpha: 0.16 })
        .stroke({ width: 2.5, color: CONFIG.COLORS.THREAT_LINE, alpha: 0.95 });

      // Highlight doomed target cell
      this.threatSourceGfx.circle(to.x, to.y, r + 1)
        .fill({ color: CONFIG.COLORS.THREAT_LINE, alpha: 0.2 })
        .stroke({ width: 2.5, color: CONFIG.COLORS.THREAT_LINE, alpha: 0.95 });

      // Draw dashed threat line from attacker to doomed point
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 4) {
        const ux = dx / dist;
        const uy = dy / dist;
        const dash = 8;
        const gap = 5;
        for (let d = r * 0.6; d < dist - r * 0.6; d += dash + gap) {
          const end = Math.min(d + dash, dist - r * 0.6);
          this.threatSourceGfx
            .moveTo(from.x + ux * d, from.y + uy * d)
            .lineTo(from.x + ux * end, from.y + uy * end);
        }
        this.threatSourceGfx.stroke({ width: 2.4, color: CONFIG.COLORS.THREAT_LINE, alpha: 0.92 });
      }

      // Highlight blocking helper markers along Cannon / Horse / Elephant paths for clarity
      if (lookup) {
        const dc = intercept.col - intercept.attackerCol;
        const dr = intercept.row - intercept.attackerRow;
        if (intercept.attackerType === PieceType.CANNON) {
          const steps = Math.max(Math.abs(dc), Math.abs(dr));
          const step = intercept.step ?? 0;
          for (let i = 1; i < steps; i++) {
            const mp = {
              col: intercept.attackerCol + Math.sign(dc) * i,
              row: intercept.attackerRow + Math.sign(dr) * i,
            };
            const aliveAtStep = !hits.some(h => h.step < step && h.col === mp.col && h.row === mp.row) && !!lookup(mp);
            if (aliveAtStep) {
              const mpPos = logicalToScreen(mp.col, mp.row);
              this.threatSourceGfx.circle(mpPos.x, mpPos.y, r - 1)
                .stroke({ width: 2, color: 0xffb142, alpha: 0.9 });
              break;
            }
          }
        } else if (intercept.attackerType === PieceType.HORSE) {
          const leg = {
            col: intercept.attackerCol + (Math.abs(dc) === 2 ? Math.sign(dc) : 0),
            row: intercept.attackerRow + (Math.abs(dr) === 2 ? Math.sign(dr) : 0),
          };
          const legPos = logicalToScreen(leg.col, leg.row);
          this.threatSourceGfx.circle(legPos.x, legPos.y, 5)
            .stroke({ width: 2, color: 0xffb142, alpha: 0.9 });
        } else if (intercept.attackerType === PieceType.ELEPHANT) {
          const eye = { col: intercept.attackerCol + dc / 2, row: intercept.attackerRow + dr / 2 };
          const eyePos = logicalToScreen(eye.col, eye.row);
          this.threatSourceGfx.circle(eyePos.x, eyePos.y, 5)
            .stroke({ width: 2, color: 0xffb142, alpha: 0.9 });
        }
      }
    }
  }

  /** Highlight a single enemy intercepting (col, row) and its attack line when hovered. */
  showThreatSource(
    intercept: { col: number; row: number; attackerCol: number; attackerRow: number; attackerType?: PieceType; step?: number },
    lookup?: (p: Point) => PieceType | undefined,
    hits: (Point & { step: number })[] = [],
  ): void {
    this.showThreatSources([intercept], lookup, hits);
  }

  // ── Valid placements (gold dots matching hover style) ─────────

  showValidPlacements(points: Point[]): void {
    this.validGfx.clear();
    for (const p of points) {
      const pos = logicalToScreen(p.col, p.row);
      // Gold dot (matching original hover style but with pulse)
      this.validGfx.circle(pos.x, pos.y, 8)
        .fill({ color: 0xffd700, alpha: 0.6 });
      this.validGfx.circle(pos.x, pos.y, 14)
        .fill({ color: 0xffd700, alpha: 0.12 });
    }
    if (this.pulseTween) { this.pulseTween.kill(); this.pulseTween = null; }
    if (points.length > 0) {
      // 有限次数：无限 tween 在玩家思考期间常驻唤醒 gsap ticker，手机发热
      this.pulseTween = gsap.to(this.validGfx, {
        alpha: 0.35,
        duration: 0.8,
        yoyo: true,
        repeat: 5,
        ease: 'sine.inOut',
      });
    }
  }

  // ── Skill range (reference-counted, persistent) ───────────────

  /** Add/update a persistent skill range for a piece. Overlapping points from
   *  multiple pieces are reference-counted so removing one piece keeps the
   *  indicator alive when another piece still targets that cell. */
  addSkillRange(id: string, points: Point[]): void {
    // Remove previous entry for this id
    this.removeSkillRange(id);
    this.skillRangeMap.set(id, points);
    for (const p of points) {
      const key = `${p.col},${p.row}`;
      this.pointRefCount.set(key, (this.pointRefCount.get(key) || 0) + 1);
    }
    this.redrawSkillGfx();
  }

  /** Remove a persistent skill range. */
  removeSkillRange(id: string): void {
    const oldPoints = this.skillRangeMap.get(id);
    if (!oldPoints) return;
    for (const p of oldPoints) {
      const key = `${p.col},${p.row}`;
      const count = this.pointRefCount.get(key) || 1;
      if (count <= 1) {
        this.pointRefCount.delete(key);
      } else {
        this.pointRefCount.set(key, count - 1);
      }
    }
    this.skillRangeMap.delete(id);
    this.redrawSkillGfx();
  }

  /** Show a temporary preview skill range (replaces any previous preview). */
  showSkillRange(points: Point[]): void {
    this.addSkillRange(PREVIEW_KEY, points);
  }

  /** Clear the temporary preview. */
  clearSkillPreview(): void {
    this.removeSkillRange(PREVIEW_KEY);
    this.clearPreviewMarkers();
  }

  /** Clear ALL persistent skill ranges (turn end / confirm). */
  clearAllSkillRanges(): void {
    this.skillRangeMap.clear();
    this.pointRefCount.clear();
    this.redrawSkillGfx();
  }

  private redrawSkillGfx(): void {
    this.skillGfx.clear();
    if (this.flashTween) { this.flashTween.kill(); this.flashTween = null; }
    const r = Layout.pieceRadius + 0.5;
    const innerR = r - 2;
    const dashCount = 12;
    const dashAngle = (Math.PI * 2) / dashCount;
    const gapAngle = dashAngle * 0.45;

    for (const key of this.pointRefCount.keys()) {
      const [col, row] = key.split(',').map(Number);
      const pos = logicalToScreen(col, row);
      // Outer glow ring (brighter, wider)
      this.skillGfx.circle(pos.x, pos.y, r)
        .stroke({ width: 5, color: CONFIG.COLORS.SKILL_RANGE, alpha: 0.35 });
      // Inner solid fill (semi-transparent)
      this.skillGfx.circle(pos.x, pos.y, innerR)
        .fill({ color: CONFIG.COLORS.SKILL_RANGE, alpha: 0.35 });
      // Dashed border ring
      for (let i = 0; i < dashCount; i++) {
        const start = i * dashAngle;
        const end = start + dashAngle - gapAngle;
        this.skillGfx.moveTo(
          pos.x + Math.cos(start) * r,
          pos.y + Math.sin(start) * r,
        );
        this.skillGfx.arc(pos.x, pos.y, r, start, end);
      }
      this.skillGfx.stroke({ width: 3, color: 0xff8833, alpha: 0.95 });
    }
    // Flash animation（有限次数：技能圈在放置后常驻到确认，无限 tween 会让
    // gsap ticker 全程不睡眠）
    if (this.pointRefCount.size > 0) {
      this.flashTween = gsap.to(this.skillGfx, {
        alpha: 0.55,
        duration: 0.5,
        yoyo: true,
        repeat: 5,
        ease: 'sine.inOut',
      });
    }
    this.skillGfx.alpha = 1;
  }

  clearEnemyThreat(): void {
    this.enemyThreatGfx.clear();
  }

  /** 高亮单个被点击敌方单位的选中圈与自身威胁（禁区）范围 */
  showEnemyThreat(col: number, row: number, range: Point[]): void {
    this.enemyThreatGfx.clear();
    const origin = logicalToScreen(col, row);
    const r = Layout.pieceRadius || 20;
    this.enemyThreatGfx.circle(origin.x, origin.y, r + 5)
      .stroke({ width: 3, color: 0xffd700, alpha: 0.95 });

    for (const p of range) {
      const pos = logicalToScreen(p.col, p.row);
      const d = 8;
      this.enemyThreatGfx
        .moveTo(pos.x, pos.y - d)
        .lineTo(pos.x + d, pos.y)
        .lineTo(pos.x, pos.y + d)
        .lineTo(pos.x - d, pos.y)
        .closePath()
        .fill({ color: 0xff4757, alpha: 0.32 })
        .stroke({ width: 1.5, color: 0xff6b81, alpha: 0.9 });
    }
  }

  // ── Forbidden zones (red dots) ────────────────────────────────

  showForbiddenZones(points: Point[]): void {
    this.forbiddenGfx.clear();
    const r = Layout.pieceRadius - 1;
    for (const p of points) {
      const pos = logicalToScreen(p.col, p.row);
      this.forbiddenGfx.circle(pos.x, pos.y, r)
        .fill({ color: CONFIG.COLORS.ENEMY_FILL, alpha: 0.12 });
      this.forbiddenGfx.circle(pos.x, pos.y, r)
        .stroke({ width: 1, color: CONFIG.COLORS.ENEMY_STROKE, alpha: 0.7 });
    }
  }

  // ── Eliminating flash animation ───────────────────────────────

  playEliminating(col: number, row: number): gsap.core.Timeline {
    const pos = logicalToScreen(col, row);
    const flash = new Graphics();
    flash.circle(0, 0, 8).fill({ color: 0xff0000, alpha: 0.9 });
    flash.x = pos.x;
    flash.y = pos.y;
    this.eliminatingLayer.addChild(flash);

    const tl = gsap.timeline({
      onComplete: () => {
        flash.removeFromParent();
        flash.destroy();
      },
    });
    tl.to(flash.scale, { x: 3.5, y: 3.5, duration: 0.5, ease: 'power2.out' }, 0);
    tl.to(flash, { alpha: 0, duration: 0.5, ease: 'power2.out' }, 0);
    return tl;
  }

  // ── Clear ─────────────────────────────────────────────────────

  /** Clear transient overlays (forbidden, valid, hover, eliminating).
   *  Does NOT clear persistent skill ranges — use clearAllSkillRanges() for that. */
  clear(): void {
    this.forbiddenGfx.clear();
    this.validGfx.clear();
    this.formationDangerGfx.clear();
    this.enemyThreatGfx.clear();
    this.threatSourceGfx.clear();
    this.hoverGfx.clear();
    this.clearReticle();
    this.validGfx.alpha = 1;

    this.clearEliminatingLayer();

    if (this.pulseTween) { this.pulseTween.kill(); this.pulseTween = null; }
  }

  /** Clear everything including persistent skill ranges. */
  clearAll(): void {
    this.clear();
    this.clearAllSkillRanges();
  }

  private clearEliminatingLayer(): void {
    while (this.eliminatingLayer.children.length > 0) {
      const child = this.eliminatingLayer.children[0];
      child.removeFromParent();
      child.destroy({ children: true });
    }
  }

  destroy(): void {
    if (this.pulseTween) { this.pulseTween.kill(); this.pulseTween = null; }
    if (this.flashTween) { this.flashTween.kill(); this.flashTween = null; }
    gsap.killTweensOf(this.snapScale);
    gsap.killTweensOf(this.snapFlash);
    this.clearPreviewMarkers();
    this.idleGfx.destroy();
    this.forbiddenGfx.destroy();
    this.validGfx.destroy();
    this.formationDangerGfx.destroy();
    this.enemyThreatGfx.destroy();
    this.threatSourceGfx.destroy();
    this.skillGfx.destroy();
    this.previewMarkerGfx.destroy();
    this.hoverGfx.destroy();
    this.reticleGfx.destroy();
    this.previewBadge.destroy();
    this.clearEliminatingLayer();
    this.eliminatingLayer.destroy();
    this.skillRangeMap.clear();
    this.pointRefCount.clear();
    this.container.destroy({ children: true });
    this.belowContainer.destroy({ children: true });
  }
}
