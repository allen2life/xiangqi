import QRCode from 'qrcode';
import { getMakerLang, mt } from './i18n';
import type { AuthorRecord, MakerEnemyKind, MakerHandKind, PuzzleSpec } from './types';

const ENEMY_CHAR: Record<MakerEnemyKind, string> = {
  soldier: '卒',
  cannon: '砲',
  chariot: '車',
  horse: '馬',
  elephant: '象',
  advisor: '士',
  general: '將',
};

const HAND_CHAR: Record<MakerHandKind, string> = {
  pawn: '兵',
  cannon: '炮',
  chariot: '車',
  horse: '馬',
  elephant: '相',
  advisor: '仕',
  general: '帥',
};

/**
 * Render a clean, answer-free Xiangqi puzzle poster card (PNG data URL)
 * containing only the initial enemy formation, hand pieces, author stats, and QR code.
 */
export async function renderPuzzleShareCard(
  puzzle: PuzzleSpec,
  shareUrl: string,
  hookText: string,
  author?: AuthorRecord,
): Promise<string> {
  const W = 720;
  const H = 1040;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D unavailable');

  // Deep obsidian background gradient matching XiangqiBlast
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#141726');
  bg.addColorStop(0.55, '#19223a');
  bg.addColorStop(1, '#0e1b33');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Outer gold frame
  ctx.strokeStyle = 'rgba(212, 175, 55, 0.35)';
  ctx.lineWidth = 2;
  ctx.strokeRect(24, 24, W - 48, H - 48);

  // Header
  ctx.fillStyle = '#f5d061';
  ctx.font = '700 38px "Noto Serif SC", "STKaiti", serif';
  ctx.textAlign = 'center';
  ctx.fillText(mt('app.title'), W / 2, 86);

  ctx.fillStyle = 'rgba(232, 226, 214, 0.78)';
  ctx.font = '500 20px "Noto Sans SC", system-ui, sans-serif';
  ctx.fillText(hookText.slice(0, 34), W / 2, 126);

  // Board box
  const boardBoxW = 580;
  const boardBoxH = 520;
  const cell = Math.min(
    Math.floor((boardBoxW - 64) / Math.max(1, puzzle.cols - 1)),
    Math.floor((boardBoxH - 64) / Math.max(1, puzzle.rows - 1)),
  );
  const gridW = cell * (puzzle.cols - 1);
  const gridH = cell * (puzzle.rows - 1);
  const ox = Math.round((W - gridW) / 2);
  const oy = Math.round(165 + (boardBoxH - gridH) / 2);

  // Carved wood surface
  const pad = Math.round(cell * 0.56);
  const wood = ctx.createLinearGradient(ox - pad, oy - pad, ox + gridW + pad, oy + gridH + pad);
  wood.addColorStop(0, '#caa76c');
  wood.addColorStop(0.5, '#b89463');
  wood.addColorStop(1, '#9d794d');
  ctx.fillStyle = wood;
  ctx.beginPath();
  ctx.roundRect(ox - pad, oy - pad, gridW + pad * 2, gridH + pad * 2, 14);
  ctx.fill();
  ctx.strokeStyle = '#5d4037';
  ctx.lineWidth = 4;
  ctx.stroke();

  // Grid lines
  ctx.strokeStyle = 'rgba(58, 36, 22, 0.75)';
  ctx.lineWidth = 1.6;
  for (let r = 0; r < puzzle.rows; r++) {
    ctx.beginPath();
    ctx.moveTo(ox, oy + r * cell);
    ctx.lineTo(ox + gridW, oy + r * cell);
    ctx.stroke();
  }
  for (let c = 0; c < puzzle.cols; c++) {
    ctx.beginPath();
    ctx.moveTo(ox + c * cell, oy);
    ctx.lineTo(ox + c * cell, oy + gridH);
    ctx.stroke();
  }

  // Obstacles
  const pieceR = Math.round(cell * 0.39);
  for (const o of puzzle.obstacles) {
    const x = ox + o.col * cell;
    const y = oy + o.row * cell;
    ctx.fillStyle = o.type === 'city' ? '#7a5230' : '#4a5568';
    ctx.strokeStyle = '#d4af37';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(x - pieceR * 0.85, y - pieceR * 0.85, pieceR * 1.7, pieceR * 1.7, 8);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#e8e2d6';
    ctx.font = `700 ${Math.round(pieceR * 0.9)}px "STKaiti", serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(o.type === 'city' ? '城' : '石', x, y + 1);
  }

  // Enemy pieces (initial layout only, never player moves)
  for (const e of puzzle.enemies) {
    const x = ox + e.col * cell;
    const y = oy + e.row * cell;
    ctx.fillStyle = '#1f2937';
    ctx.strokeStyle = '#d4af37';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(x, y, pieceR, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#f8f1e4';
    ctx.font = `700 ${Math.round(pieceR * 1.15)}px "STKaiti", "Noto Serif SC", serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(ENEMY_CHAR[e.type] ?? '卒', x, y + 2);
  }

  // Hand preview strip + compact corner QR footer
  const isEn = getMakerLang() === 'en';
  const footerY = 740;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
  ctx.font = '600 18px "Inter", "Noto Sans SC", system-ui, sans-serif';
  const ruleSummary = isEn
    ? `${mt('hint.handPrefix')} · ${puzzle.maxPieces} pcs / ${puzzle.maxTurns} turn · ${puzzle.cols}×${puzzle.rows}`
    : `${mt('hint.handPrefix')} · 限 ${puzzle.maxPieces} 子 / ${puzzle.maxTurns} 回合 · ${puzzle.cols}×${puzzle.rows}`;
  ctx.fillText(ruleSummary, 60, footerY + 28);

  const visibleHand = puzzle.hand.slice(0, 6);
  const chipGap = visibleHand.length > 4 ? 62 : 70;
  const chipR = visibleHand.length > 4 ? 24 : 26;
  visibleHand.forEach((h, i) => {
    const x = 86 + i * chipGap;
    const y = footerY + 80;
    ctx.fillStyle = '#8b1e24';
    ctx.strokeStyle = '#f5d061';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(x, y, chipR, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#ffe8a3';
    ctx.font = `700 ${chipR}px "STKaiti", "Noto Serif SC", serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(HAND_CHAR[h] ?? '兵', x, y + 2);
    if (isEn) {
      ctx.fillStyle = 'rgba(248, 235, 202, 0.85)';
      ctx.font = '600 11px "Inter", system-ui, sans-serif';
      ctx.fillText(mt(`piece.${h}`), x, y + chipR + 14);
    }
  });

  if (author) {
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#f5d061';
    ctx.font = '600 19px "Inter", "Noto Sans SC", system-ui, sans-serif';
    const statLine = isEn
      ? `${'★'.repeat(author.stars)} · ${author.pieces} pcs · ${author.turns} turn · ${author.score} pts`
      : `${'★'.repeat(author.stars)} · ${author.pieces}${mt('stat.pieces')} · ${author.turns}${mt('stat.turns')} · ${author.score}分`;
    ctx.fillText(statLine, 60, footerY + 158);
  }

  // Subtle English piece legend line for overseas players
  if (isEn) {
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = 'rgba(232, 226, 214, 0.56)';
    ctx.font = '500 12px "Inter", system-ui, sans-serif';
    ctx.fillText('車 Chariot · 馬 Horse · 炮 Cannon · 兵/卒 Pawn · 象 Elephant · 士 Advisor · 將 General', 60, footerY + 194);
  }

  // Unobtrusive corner QR code on bottom-right
  const qrSize = 136;
  const qrX = W - qrSize - 58;
  const qrY = footerY + 26;
  const qrCanvas = document.createElement('canvas');
  await QRCode.toCanvas(qrCanvas, shareUrl, {
    width: qrSize,
    margin: 1,
    color: { dark: '#141726', light: '#f8f4ea' },
  });
  ctx.drawImage(qrCanvas, qrX, qrY, qrSize, qrSize);
  ctx.fillStyle = 'rgba(232, 226, 214, 0.62)';
  ctx.font = '600 11px "Inter", "Noto Sans SC", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(isEn ? 'Scan to Play' : '扫码破阵', qrX + qrSize / 2, qrY + qrSize + 18);

  return canvas.toDataURL('image/png');
}
