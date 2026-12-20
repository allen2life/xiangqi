import { getLang } from '../i18n';

export const CAMPAIGN_LEVEL_COUNT = 20;

export interface LevelMeta {
  level: number;
  nameZh: string;
  nameEn: string;
  tipZh: string;
  tipEn: string;
}

export const LEVEL_META_LIST: Record<number, LevelMeta> = {
  1: {
    level: 1,
    nameZh: "当头炮",
    nameEn: "Central Cannon",
    tipZh: "石像也能当炮架，炮能隔着它打穿一排敌棋",
    tipEn: "Use a statue as a screen to fire through a line of enemies.",
  },
  2: {
    level: 2,
    nameZh: "车行十字",
    nameEn: "Crossroads",
    tipZh: "车能沿横线和竖线同时进攻",
    tipEn: "A Chariot strikes along its row and column.",
  },
  3: {
    level: 3,
    nameZh: "八面跃马",
    nameEn: "Eight Leaps",
    tipZh: "马走日，试试一马八吃",
    tipEn: "A Horse leaps in an L. Can you take all eight?",
  },
  4: {
    level: 4,
    nameZh: "解开马腿",
    nameEn: "Free the Horse",
    tipZh: "兵挡住了马腿，试试先放车，接着放马再确认",
    tipEn: "A Soldier blocks the leap. Place a Chariot, then a Horse before confirming.",
  },
  5: {
    level: 5,
    nameZh: "破卫擒将",
    nameEn: "Break the Guard",
    tipZh: "先用车吃掉中路护卫卒，再用炮擒将。撞盾后不能补攻。",
    tipEn: "Take the guard with your Chariot first. A shielded hit uses up the Cannon’s shot.",
  },
  6: {
    level: 6,
    nameZh: "借兵架炮",
    nameEn: "Living Screen",
    tipZh: "中路缺炮架，先放一兵",
    tipEn: "Supply the missing screen with a Soldier.",
  },
  7: {
    level: 7,
    nameZh: "过河兵",
    nameEn: "Across the River",
    tipZh: "过河兵可横吃，先从侧翼除掉前兵",
    tipEn: "Crossed Soldiers strike sideways—clear the front from a flank first.",
  },
  8: {
    level: 8,
    nameZh: "双车分路",
    nameEn: "Twin Files",
    tipZh: "两车分守左右，各找十字交点",
    tipEn: "Find a crossing for each Chariot.",
  },
  9: {
    level: 9,
    nameZh: "拆卫开路",
    nameEn: "Open the Palace",
    tipZh: "先除士与宫内护卫，再攻将",
    tipEn: "Strip the palace guards first.",
  },
  10: {
    level: 10,
    nameZh: "借马架炮",
    nameEn: "Horse as Screen",
    tipZh: "马踏双翼，给中路炮当架",
    tipEn: "Fork the flanks and screen the Cannon.",
  },
  11: {
    level: 11,
    nameZh: "象守河岸",
    nameEn: "River Watch",
    tipZh: "象走田不过河，象眼要留空",
    tipEn: "Keep the Elephant’s diagonal clear.",
  },
  12: {
    level: 12,
    nameZh: "九宫飞士",
    nameEn: "Palace Diagonals",
    tipZh: "士不出九宫，斜吃四角",
    tipEn: "Strike all four palace corners.",
  },
  13: {
    level: 13,
    nameZh: "中宫重围",
    nameEn: "Palace Siege",
    tipZh: "城挡车路，马从侧翼入宫",
    tipEn: "Flank the walls with a Horse.",
  },
  14: {
    level: 14,
    nameZh: "两翼齐飞",
    nameEn: "Split Attack",
    tipZh: "先破城，再扫两侧边兵",
    tipEn: "Break the city and sweep both edges.",
  },
  15: {
    level: 15,
    nameZh: "双王照面",
    nameEn: "Facing Generals",
    tipZh: "横向破城碎石，帅坐中路",
    tipEn: "Clear the central file for your General.",
  },
  16: {
    level: 16,
    nameZh: "侧翼突围",
    nameEn: "Flank Attack",
    tipZh: "借右路的卒架炮，试试一炮打掉两名护卫",
    tipEn: "Use a Soldier on the right as a screen to hit both guards.",
  },
  17: {
    level: 17,
    nameZh: "叠石藏将",
    nameEn: "Stone Curtain",
    tipZh: "石像可留，试试从侧面擒将",
    tipEn: "Bypass the statues from the side.",
  },
  18: {
    level: 18,
    nameZh: "九路开局",
    nameEn: "Nine Files",
    tipZh: "盯住双士双象，别漏掉宫中兵",
    tipEn: "Clear both guards, elephants and palace soldier.",
  },
  19: {
    level: 19,
    nameZh: "侧路破阵",
    nameEn: "Side Entrance",
    tipZh: "先拆宫外护卫，再沿底线进攻",
    tipEn: "Remove guards and attack along the back rank.",
  },
  20: {
    level: 20,
    nameZh: "一线定局",
    nameEn: "Open File",
    tipZh: "两炮分破双石，车破城，帅照将",
    tipEn: "Two Cannons, one city and an open file.",
  },
};

export function getLevelMeta(level: number): LevelMeta | null {
  return LEVEL_META_LIST[level] ?? null;
}

export function getFormationName(level: number): string {
  const meta = getLevelMeta(level);
  if (!meta) return '';
  return getLang() === 'zh' ? meta.nameZh : meta.nameEn;
}

export function getFormationTip(level: number): string {
  const meta = getLevelMeta(level);
  if (!meta) return '';
  return getLang() === 'zh' ? meta.tipZh : meta.tipEn;
}
