import { Renderer, Sprite, Rectangle, Texture } from 'pixi.js';

type StrokeData = {
  frame: Rectangle;
  centroid: { x: number; y: number };
};

export type CharacterData = {
  fullTexture: Texture;
  mask?: Texture;
  halves?: Texture[];
  radicals?: StrokeData[];
  strokes: StrokeData[];
};

// Centre lines traced in the 64×64 icon coordinate system. At intersections
// each source pixel belongs to exactly one stroke. Alpha comes from the PNG.
type Lines = number[][];
const car = [[15,18,49,16],[19,22,22,39],[23,25,44,23,41,36],[25,31,42,30],[25,36,41,36],[12,43,52,42],[32,11,31,52]];
const horse = [[19,15,21,36],[19,15,47,13],[25,22,45,20],[25,28,45,26],[34,17,33,34],[21,35,49,33,45,49,36,47],
  [19,38,14,47],[25,39,26,47],[32,38,34,45],[38,37,41,42]];
const pawn = [[42,13,25,19],[22,17,24,39],[26,26,47,24],[37,29,37,38],[12,39,53,37],[28,43,14,51],[36,43,49,51]];
const elephant = [[14,21,25,12],[26,15,37,14,33,20],[18,20,19,31],[22,22,46,20,44,29],[24,29,43,29],
  [31,24,30,32,16,37],[30,33,34,36,35,50,25,48],[28,37,14,43],[30,42,13,50],[48,32,37,38],[37,41,52,49]];
const dragon = [[21,10,21,16],[12,16,30,16],[16,19,18,25],[26,19,24,25],[12,26,31,26],
  [15,33,15,52],[15,33,17,31,25,31,28,34,28,50,25,52],[16,38,27,38],[16,44,27,44],
  [36,11,36,21,48,21,49,27,36,28,36,48,39,52,50,52,52,47],[36,15,51,15],[36,33,50,33],[36,38,50,38],[36,44,50,44]];
const traces: Record<string, Lines> = {
  chariot: car, chariot_tank: car, horse, horse_iron: horse, pawn, pawn_engineer: pawn,
  loong_piece: dragon, loong_flame: dragon, elephant_mengma: elephant,
  pawn_e: [[30,11,32,17],[15,19,50,17],[25,22,17,36],[25,27,30,34],[41,22,35,35],[42,27,47,34],[12,41,53,39],[32,35,32,53]],
  cannon: [[13,22,15,32],[27,20,22,28],[21,13,16,51],[22,35,26,44],
    [37,12,28,29],[35,21,49,19,45,40,41,39],[34,28,40,27,38,36,34,35],[31,28,31,49,52,48,50,40]],
  cannon_e: [[12,23,27,21],[19,24,12,40],[16,35,17,48],[19,34,26,32,24,46,21,45],
    [35,12,27,27],[34,22,49,19,45,42,41,40],[30,30,39,28,37,37,34,36],[32,36,32,50,52,49,50,41]],
  elephant: [[12,24,29,22],[22,12,21,51],[21,24,12,42],[23,29,28,36],
    [32,15,34,51],[36,18,49,17,47,48,37,47],[36,28,48,27],[37,37,48,36]],
  elephant_e: elephant,
  advisor: [[26,13,12,34],[20,28,20,51],[25,30,53,28],[38,13,38,46],[27,47,51,45]],
  advisor_e: [[12,31,53,29],[32,14,32,47],[17,48,48,46]],
  general: [[23,12,19,18],[14,19,16,50],[18,22,28,21,26,29,19,30],[19,36,28,35,26,46,19,45],
    [33,21,35,41],[36,24,50,22,49,40,45,39],[41,12,41,52]],
  general_e: [[17,16,16,27,21,26],[12,35,25,33],[18,36,14,49],[25,12,25,52],[40,12,29,23],
    [40,17,51,17,45,23,31,32],[37,21,42,25],[33,25,37,29],[28,36,54,34],[33,40,39,44],[45,27,45,50,37,48]],
};

// Radical / structural-component groupings referencing stroke indices in `traces`.
// Each character splits into 2-4 crisp, immediately recognizable Chinese components.
type Groups = number[][];
const carRadicals: Groups = [[0], [1, 2, 3, 4], [5], [6]]; // 車: 上横 + 中框 + 下横 + 贯通中竖
const horseRadicals: Groups = [[0, 1, 2, 3, 4], [5], [6, 7, 8, 9]]; // 馬: 马首身 + 弯钩 + 四点底(灬)
const pawnRadicals: Groups = [[0, 1, 2, 3, 4], [5], [6]]; // 兵: 丘 + 左撇 + 右点(八)
const elephantRadicals: Groups = [[0, 1], [2, 3, 4], [5, 6, 7, 8, 9, 10]]; // 象: 象首 + 象身 + 象足
const dragonRadicals: Groups = [[0, 1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12, 13]]; // 龍: 立 + 月 + 龙身
const radicalGroups: Record<string, Groups> = {
  chariot: carRadicals, chariot_tank: carRadicals,
  horse: horseRadicals, horse_iron: horseRadicals,
  pawn: pawnRadicals, pawn_engineer: pawnRadicals,
  pawn_e: [[0, 1], [2, 3], [4, 5], [6, 7]], // 卒: 亠 + 左人 + 右人 + 十
  cannon: [[0, 1, 2, 3], [4, 5], [6, 7]], // 炮: 火 + 勹 + 己
  cannon_e: [[0, 1, 2, 3], [4, 5], [6, 7]], // 砲: 石 + 勹 + 己
  elephant: [[0, 1, 2, 3], [4, 5, 6, 7]], // 相: 木 + 目
  elephant_e: elephantRadicals, elephant_mengma: elephantRadicals,
  advisor: [[0, 1], [2, 3, 4]], // 仕: 亻 + 士
  advisor_e: [[0], [1], [2]], // 士: 上横 + 中竖 + 下横
  general: [[0, 1, 2, 3], [4, 5, 6]], // 帥: 𠂤 + 巾
  general_e: [[0, 1, 2, 3], [4, 5, 6, 7], [8, 9, 10]], // 將: 丬 + 夕 + 寸
  loong_piece: dragonRadicals, loong_flame: dragonRadicals,
};

function distance(x: number, y: number, path: number[]): number {
  let best = Infinity;
  for (let i = 2; i < path.length; i += 2) {
    const a = path[i-2], b = path[i-1], dx = path[i]-a, dy = path[i+1]-b;
    const t = Math.max(0, Math.min(1, ((x-a)*dx+(y-b)*dy)/(dx*dx+dy*dy)));
    best = Math.min(best, (x-a-t*dx)**2 + (y-b-t*dy)**2);
  }
  return best;
}

function traceIcon(key: string, texture: Texture): CharacterData | null {
  const baseKey = traces[key] ? key : key.slice(0, -2);
  const lines = traces[baseKey];
  if (!lines || typeof document === 'undefined') return null;
  const groups = radicalGroups[baseKey] ?? lines.map((_, idx) => [idx]);
  const strokeToRadical = new Int16Array(lines.length).fill(0);
  for (let r = 0; r < groups.length; r++) {
    for (const strokeIdx of groups[r]) {
      if (strokeIdx >= 0 && strokeIdx < lines.length) strokeToRadical[strokeIdx] = r;
    }
  }
  const canvas = document.createElement('canvas');
  canvas.width = 66 * (lines.length + 1 + groups.length);
  canvas.height = 66;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(texture.source.resource as HTMLImageElement, 1, 1);
  const src = ctx.getImageData(1, 1, 64, 64).data;
  const atlas = ctx.createImageData(canvas.width, canvas.height);
  const sums = lines.map(() => ({x:0, y:0, weight:0}));
  const rSums = groups.map(() => ({x:0, y:0, weight:0}));
  for (let i = 0; i < 4096; i++) {
    const alpha = src[4*i+3];
    if (!alpha) continue;
    const x = i%64 + .5, y = Math.floor(i/64) + .5;
    let id = 0, best = Infinity;
    for (let j = 0; j < lines.length; j++) {
      const d = distance(x,y,lines[j]);
      if (d < best) { id = j; best = d; }
    }
    sums[id].x += x*alpha;
    sums[id].y += y*alpha;
    sums[id].weight += alpha;
    const rId = strokeToRadical[id];
    rSums[rId].x += x*alpha;
    rSums[rId].y += y*alpha;
    rSums[rId].weight += alpha;
    const offset = 4*((Math.floor(y)+1)*canvas.width+Math.floor(x)+1);
    // Slot 0 = full white mask, 1..N = individual strokes, N+1..N+G = radical blocks.
    const slots = [0, id + 1, lines.length + 1 + rId];
    for (const index of slots) {
      const slot = offset + 264*index;
      atlas.data.fill(255,slot,slot+3);
      atlas.data[slot+3] = alpha;
    }
  }
  ctx.putImageData(atlas,0,0);
  const source = Texture.from(canvas, true).source;
  const frame = (i: number) => new Rectangle(66*i+1,1,64,64);
  return {
    fullTexture: texture,
    mask: new Texture({source, frame: frame(0)}),
    strokes: sums.map(({x,y,weight},i) => ({
      frame: frame(i+1), centroid: weight ? { x:x/weight, y:y/weight } : {x:32,y:32},
    })),
    radicals: rSums.map(({x,y,weight},i) => ({
      frame: frame(lines.length + 1 + i), centroid: weight ? { x:x/weight, y:y/weight } : {x:32,y:32},
    })),
  };
}

export class CharacterStrokeExtractor {
  private renderer: Renderer;

  constructor(renderer: Renderer) {
    this.renderer = renderer;
  }

  /** Extract stroke fragments from piece icon Textures. Falls back to grid
   *  subdivision when flood-fill produces no connected components (which
   *  happens with anti-aliased PNG edges). */
  extract(textureMap: Map<string, Texture>): Map<string, CharacterData> {
    const result = new Map<string, CharacterData>();
    for (const [key, tex] of textureMap.entries()) {
      try {
        const data = traceIcon(key, tex) ?? this.extractSingle(tex);
        if (data) result.set(key, data);
      } catch (e) {
        console.warn(`[CharacterStrokeExtractor] Failed for "${key}":`, e);
      }
    }
    return result;
  }

  private extractSingle(texture: Texture): CharacterData | null {
    const sprite = new Sprite(texture);
    const fullTexture = texture;
    const pixelResult = this.renderer.extract.pixels(sprite);
    const w = pixelResult.width;
    const h = pixelResult.height;
    const pixels = pixelResult.pixels;
    sprite.destroy();

    if (!pixels || pixels.length === 0) return null;

    // Try flood-fill on alpha channel first
    const strokes = this.floodFillStrokes(pixels, w, h);
    if (strokes.length > 0) {
      return { fullTexture, strokes };
    }

    // Fallback: subdivide into a grid (anti-aliased PNGs often have no clean
    // alpha edge for flood-fill to follow).
    return { fullTexture, strokes: this.gridFragments(w, h) };
  }

  private floodFillStrokes(pixels: Uint8ClampedArray | Uint8Array, w: number, h: number): StrokeData[] {
    const visited = new Uint8Array(w * h);
    const components: Array<Array<{ x: number; y: number }>> = [];

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = y * w + x;
        if (visited[idx]) continue;
        if (pixels[idx * 4 + 3] < 16) continue;

        const comp: Array<{ x: number; y: number }> = [];
        const stack: Array<{ x: number; y: number }> = [{ x, y }];
        visited[idx] = 1;

        while (stack.length > 0) {
          const p = stack.pop()!;
          comp.push(p);
          visited[p.y * w + p.x] = 1;
          for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
            const nx = p.x + dx;
            const ny = p.y + dy;
            if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
            const ni = ny * w + nx;
            if (visited[ni]) continue;
            if (pixels[ni * 4 + 3] < 16) continue;
            visited[ni] = 1;
            stack.push({ x: nx, y: ny });
          }
        }
        if (comp.length >= 3) components.push(comp);
      }
    }

    return components.map(comp => {
      let minX = w, minY = h, maxX = 0, maxY = 0, cx = 0, cy = 0;
      for (const p of comp) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
        cx += p.x; cy += p.y;
      }
      return {
        frame: new Rectangle(minX, minY, maxX - minX + 1, maxY - minY + 1),
        centroid: { x: cx / comp.length, y: cy / comp.length },
      };
    });
  }

  /** Subdivide into a 4×4 grid of fragments — always produces visible pieces. */
  private gridFragments(w: number, h: number): StrokeData[] {
    const cols = 4, rows = 4;
    const cellW = w / cols;
    const cellH = h / rows;
    const fragments: StrokeData[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        fragments.push({
          frame: new Rectangle(
            Math.round(c * cellW), Math.round(r * cellH),
            Math.round(cellW), Math.round(cellH),
          ),
          centroid: {
            x: Math.round((c + 0.5) * cellW),
            y: Math.round((r + 0.5) * cellH),
          },
        });
      }
    }
    return fragments;
  }
}
