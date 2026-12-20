import { getLang, setLang } from '../i18n';

export type MakerLang = 'zh' | 'en';

const STRINGS: Record<MakerLang, Record<string, string>> = {
  zh: {
    'app.title': '你布阵，我来破',
    'app.subtitle': '龙魂象棋 · 社交破阵工坊',
    'mode.edit': '布阵中',
    'mode.trial': '亲自试解',
    'mode.challenge': '好友挑战',
    'submode.tweak': '随手改阵',
    'submode.free': '自由布阵',
    'btn.undo': '撤销',
    'btn.reset': '恢复',
    'btn.clear': '清空',
    'btn.template': '换阵',
    'btn.testSolve': '亲自试解',
    'btn.backEdit': '返回改阵',
    'btn.retry': '重来',
    'btn.confirm': '确认破阵',
    'btn.share': '生成挑战链接',
    'btn.copyLink': '复制挑战链接',
    'btn.systemShare': '发给好友',
    'btn.saveCard': '保存棋题图',
    'btn.shareResult': '回传我的成绩',
    'btn.counterChallenge': '换我出题',
    'btn.remixThis': '改这盘出题',
    'btn.startFresh': '新建棋题',
    'btn.close': '关闭',
    'btn.sound': '音效',
    'btn.home': '主界面',
    'btn.lang': 'EN',

    'hint.editTweak': '点按或拖动敌子，微调 1～2 枚即可造出新题',
    'hint.editFree': '点下方棋子再点棋盘落子；拖出棋盘可移除',
    'hint.trial': '限 {maxPieces} 子 · {maxTurns} 回合破阵，亲自通关后生成链接',
    'hint.challenge': '好友布下的阵型：限 {maxPieces} 子 · {maxTurns} 回合破阵',
    'hint.handPrefix': '破阵手牌',
    'hint.dragRemove': '松手移除',

    'analysis.checking': '正在推演破法…',
    'analysis.empty': '在棋盘上摆放敌方棋子开始布阵',
    'analysis.one_piece': '有点简单，一枚棋子就能破阵。再挪动一下试试？',
    'analysis.two_piece': '不错！需要两枚棋子配合破阵。',
    'analysis.two_piece_broken': '妙！需要两子配合，且原来的解法已经失效。',
    'analysis.two_piece_multi': '精彩！需要两子配合，而且存在 {count} 种不同思路。',
    'analysis.two_piece_order': '很讲究！需要两子按特定顺序配合才能破阵。',
    'analysis.unsolved': '高难 / 需多子配合，请亲自试解验证',
    'analysis.readyBadge': '可试解',
    'analysis.multiPiece': '自定义规则（限 {maxPieces} 子 · {maxTurns} 回合），亲自通关即可分享',

    'trial.tooManyPieces': '本局最多使用 {max} 枚棋子，撤回一枚再试',
    'trial.winTitle': '试解通关！棋题已就绪',
    'trial.winSub': '你亲自破解了自己布的阵，快发给好友试试看',
    'trial.loseTitle': '这步还没破阵',
    'trial.loseSub': '可以一键重来，或返回微调阵型',
    'trial.staleNotice': '阵型已改动，需重新试解后分享',

    'challenge.winTitle': '破阵成功！',
    'challenge.loseTitle': '差一点就破了',
    'challenge.loseSub': '不限次数，换个思路再试一次',
    'challenge.authorBench': '出题者成绩：{stars}★ · {pieces}子 · {turns}回合 · {score}分',
    'challenge.friendBench': '好友回传成绩：{stars}★ · {pieces}子 · {turns}回合 · {score}分',
    'challenge.beatAuthor': '更胜一筹！你的破法超越了出题者',
    'challenge.tieAuthor': '旗鼓相当！与出题者打成平手',
    'challenge.belowAuthor': '成功破阵！还可以试试更精妙的解法',
    'result.title': '好友已破阵！',
    'result.friendWon': '好友打出了更优战绩！',
    'result.tie': '棋逢对手，战绩打平！',
    'result.authorHeld': '你的战绩更胜一筹！',
    'result.playBoard': '再玩这局',

    'stat.pieces': '用子',
    'stat.turns': '回合',
    'stat.score': '得分',
    'stat.stars': '星级',
    'stat.elapsed': '创作耗时',

    'share.hookDefault': '我摆了这个阵，两枚棋子就能破，你找得到吗？',
    'share.hookBroken': '只挪动了敌阵一两子，原来的解法就失效了，来破破看！',
    'share.hookMulti': '我用 {pieces} 枚棋子破了这阵，你能找到另一种解法吗？',
    'share.resultHook': '我破了你的阵！{stars}★ · {pieces}子 · {turns}回合 · {score}分，来比比看！',
    'share.copied': '挑战链接已复制，快发给好友吧',
    'share.resultCopied': '成绩链接已复制，发回给出题者吧',
    'share.cardSaved': '棋题图已保存（已隐藏答案）',
    'share.manualCopy': '请复制以下挑战链接：',
    'btn.copyReport': '复制战报',
    'share.reportCopied': '战报已复制，快贴到群里或社区吧！',
    'btn.rules': '规则/手牌',
    'rules.title': '棋盘与规则设置',
    'rules.board': '棋盘尺寸',
    'rules.hand': '破阵手牌（{count}/6，点上方移除，点下方添加）',
    'rules.handMin': '至少保留 1 枚手牌',
    'rules.maxPieces': '最多用子',
    'rules.maxTurns': '回合上限',
    'rules.apply': '应用设置',
    'rules.clamped': '已移除超出新棋盘边界的 {count} 枚棋子',

    'error.title': '这个挑战链接无法打开',
    'error.version': '链接对应的规则版本暂不兼容，请向好友索取最新链接。',
    'error.corrupt': '链接内容不完整或已被损坏，请检查是否复制完整。',
    'error.invalid_board': '链接中的棋盘数据异常，已安全拦截，不会影响你的记录。',
    'error.goCreate': '自己去出题',

    'tpl.lv2.name': '车行十字',
    'tpl.lv2.desc': '经典 4 卒入门阵，挪动 1～2 卒就能变出两子杀招',
    'tpl.lv2.tag': '交叉攻击',
    'tpl.lv4.name': '解开马腿',
    'tpl.lv4.desc': '石像与敌卒卡位，体验车马先后配合',
    'tpl.lv4.tag': '车马配合',
    'tpl.lv6.name': '借子架炮',
    'tpl.lv6.desc': '利用敌子或己子作炮架，打出贯穿一击',
    'tpl.lv6.tag': '借子架炮',
    'tpl.lv10.name': '破卫反转',
    'tpl.lv10.desc': '移动护卫卒，让先马后炮与先炮后马顺序反转',
    'tpl.lv10.tag': '顺序反转',

    'free.classic.name': '车兵四卒',
    'free.classic.desc': '7×7 棋盘 · 手牌 车/兵/兵 · 推荐摆 4 卒',
    'free.cannon.name': '炮兵石像',
    'free.cannon.desc': '7×7 棋盘 · 手牌 炮/兵/兵 · 可摆卒与石像',
    'free.chariotHorse.name': '车马联动',
    'free.chariotHorse.desc': '7×7 棋盘 · 手牌 马/车/兵 · 可摆卒/马/石像',

    'piece.soldier': '卒',
    'piece.pawn': '兵',
    'piece.cannon': '炮',
    'piece.chariot': '车',
    'piece.horse': '马',
    'piece.elephant': '象',
    'piece.advisor': '士',
    'piece.general': '将',
    'piece.statue': '石像',
    'piece.city': '城池',
    'piece.erase': '移除',
  },
  en: {
    'app.title': 'Set the Trap',
    'app.subtitle': 'XiangqiBlast · Social Puzzle Maker',
    'mode.edit': 'Design',
    'mode.trial': 'Self-Solve',
    'mode.challenge': 'Challenge',
    'submode.tweak': 'Quick Tweak',
    'submode.free': 'Free Build',
    'btn.undo': 'Undo',
    'btn.reset': 'Reset',
    'btn.clear': 'Clear',
    'btn.template': 'Presets',
    'btn.testSolve': 'Test Solve',
    'btn.backEdit': 'Edit Board',
    'btn.retry': 'Retry',
    'btn.confirm': 'Strike!',
    'btn.share': 'Share Challenge',
    'btn.copyLink': 'Copy Link',
    'btn.systemShare': 'Send to Friend',
    'btn.saveCard': 'Save Puzzle Card',
    'btn.shareResult': 'Send My Score',
    'btn.counterChallenge': 'My Turn to Design',
    'btn.remixThis': 'Remix This Board',
    'btn.startFresh': 'New Puzzle',
    'btn.close': 'Close',
    'btn.sound': 'Sound',
    'btn.home': 'Home',
    'btn.lang': '中文',

    'hint.editTweak': 'Tap or drag any enemy piece — tweak 1–2 pieces to craft a fresh puzzle',
    'hint.editFree': 'Pick a piece below and tap the board; drag off-board to remove',
    'hint.trial': 'Clear in ≤{maxPieces} pieces & {maxTurns} turn to unlock your share link',
    'hint.challenge': 'Friend’s trap: clear in ≤{maxPieces} pieces & {maxTurns} turn',
    'hint.handPrefix': 'Hand',
    'hint.dragRemove': 'Release to remove',

    'analysis.checking': 'Checking tactics…',
    'analysis.empty': 'Place enemy pieces on the board to begin',
    'analysis.one_piece': 'A bit easy — one piece clears it. Try shifting a piece!',
    'analysis.two_piece': 'Nice! Requires a 2-piece combo to clear.',
    'analysis.two_piece_broken': 'Clever! Needs 2 pieces, and the original solution no longer works.',
    'analysis.two_piece_multi': 'Great trap! Needs 2 pieces with {count} distinct tactics.',
    'analysis.two_piece_order': 'Sharp! Requires a specific 2-piece attack order.',
    'analysis.unsolved': 'Complex / multi-piece setup — solve it yourself to verify',
    'analysis.readyBadge': 'Ready',
    'analysis.multiPiece': 'Custom rules ({maxPieces} pcs · {maxTurns} turn) — clear it yourself to share',

    'trial.tooManyPieces': 'Max {max} pieces for this puzzle — tap a placed piece to undo',
    'trial.winTitle': 'Verified! Your Trap Is Ready',
    'trial.winSub': 'You solved your own board — send it to a friend!',
    'trial.loseTitle': 'Not Cleared Yet',
    'trial.loseSub': 'Retry right away or tweak the board',
    'trial.staleNotice': 'Board changed — solve again before sharing',

    'challenge.winTitle': 'Formation Broken!',
    'challenge.loseTitle': 'So Close!',
    'challenge.loseSub': 'Unlimited retries — try another line',
    'challenge.authorBench': 'Creator: {stars}★ · {pieces} pcs · {turns} turn · {score} pts',
    'challenge.friendBench': 'Friend’s score: {stars}★ · {pieces} pcs · {turns} turn · {score} pts',
    'challenge.beatAuthor': 'Outplayed! You beat the creator’s line',
    'challenge.tieAuthor': 'Dead even with the creator!',
    'challenge.belowAuthor': 'Cleared! Can you find an even cleaner line?',
    'result.title': 'Friend Cracked Your Trap!',
    'result.friendWon': 'Your friend beat your benchmark!',
    'result.tie': 'Dead even — exact tie!',
    'result.authorHeld': 'Your benchmark still holds!',
    'result.playBoard': 'Play This Board',

    'stat.pieces': 'Pieces',
    'stat.turns': 'Turns',
    'stat.score': 'Score',
    'stat.stars': 'Stars',
    'stat.elapsed': 'Build Time',

    'share.hookDefault': 'I set this Xiangqi trap — 2 pieces can break it. Can you find how?',
    'share.hookBroken': 'I moved just a pawn and broke the original solution. Your turn!',
    'share.hookMulti': 'I cleared my trap in {pieces} pieces — can you find another tactic?',
    'share.resultHook': 'I broke your trap! {stars}★ · {pieces} pcs · {turns} turn · {score} pts.',
    'share.copied': 'Challenge link copied!',
    'share.resultCopied': 'Result link copied — send it back!',
    'share.cardSaved': 'Puzzle card saved (solution hidden)',
    'share.manualCopy': 'Copy this challenge link:',
    'btn.copyReport': 'Copy Report',
    'share.reportCopied': 'Battle report copied — paste anywhere!',
    'btn.rules': 'Rules',
    'rules.title': 'Board & Rules',
    'rules.board': 'Board Size',
    'rules.hand': 'Hand ({count}/6 — tap to remove, add below)',
    'rules.handMin': 'Keep at least 1 piece in hand',
    'rules.maxPieces': 'Max Pieces',
    'rules.maxTurns': 'Max Turns',
    'rules.apply': 'Apply',
    'rules.clamped': 'Removed {count} out-of-bounds piece(s)',

    'error.title': 'Invalid Challenge Link',
    'error.version': 'This link uses an unsupported rule version.',
    'error.corrupt': 'This link looks incomplete or corrupted.',
    'error.invalid_board': 'The board data in this link is invalid and was safely blocked.',
    'error.goCreate': 'Create Your Own',

    'tpl.lv2.name': 'Chariot Cross',
    'tpl.lv2.desc': 'Classic 4-pawn grid — shift 1–2 pawns for crisp 2-piece combos',
    'tpl.lv2.tag': 'Crossfire',
    'tpl.lv4.name': 'Unblock the Horse',
    'tpl.lv4.desc': 'Statue & pawns block horse legs — master chariot + horse order',
    'tpl.lv4.tag': 'Chariot & Horse',
    'tpl.lv6.name': 'Cannon Mount',
    'tpl.lv6.desc': 'Use a piece as a mount to unleash a piercing cannon shot',
    'tpl.lv6.tag': 'Piercing Cannon',
    'tpl.lv10.name': 'Guard Reversal',
    'tpl.lv10.desc': 'Shift one guard pawn to flip horse-first vs cannon-first order',
    'tpl.lv10.tag': 'Order Flip',

    'free.classic.name': 'Chariot & Pawns',
    'free.classic.desc': '7×7 · Hand: Chariot / Pawn / Pawn · Try 4 enemy pawns',
    'free.cannon.name': 'Cannon & Statues',
    'free.cannon.desc': '7×7 · Hand: Cannon / Pawn / Pawn · Pawns & statues',
    'free.chariotHorse.name': 'Chariot & Horse',
    'free.chariotHorse.desc': '7×7 · Hand: Horse / Chariot / Pawn · Pawns, horses & statues',

    'piece.soldier': 'Pawn',
    'piece.pawn': 'Pawn',
    'piece.cannon': 'Cannon',
    'piece.chariot': 'Chariot',
    'piece.horse': 'Horse',
    'piece.elephant': 'Elephant',
    'piece.advisor': 'Advisor',
    'piece.general': 'General',
    'piece.statue': 'Statue',
    'piece.city': 'City',
    'piece.erase': 'Erase',
  },
};

const listeners = new Set<() => void>();

if (typeof window !== 'undefined') {
  window.addEventListener('langchange', () => {
    for (const fn of listeners) fn();
  });
}

export function getMakerLang(): MakerLang {
  return getLang();
}

export function setMakerLang(lang: MakerLang): void {
  if (getLang() === lang) return;
  setLang(lang);
}

export function onMakerLangChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function mt(key: string, params?: Record<string, string | number>): string {
  const dict = STRINGS[getLang()] ?? STRINGS.en;
  let text = dict[key] ?? STRINGS.zh[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
    }
  }
  return text;
}
