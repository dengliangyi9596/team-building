import { SCORE_PER_ANSWER, type GameConfig } from '../shared/types.js';

export const defaultConfig = (): GameConfig => ({
  quizDurationSec: 15,
  quizPoints: SCORE_PER_ANSWER,
  quiz: [
    { prompt: '一年中有多少个月包含至少 28 天？', options: ['1 个月', '2 个月', '6 个月', '12 个月'], answer: 3, explanation: '每个月都有至少 28 天，题目不是问“只有 28 天”。' },
    { prompt: '标准国际象棋棋盘共有多少个格子？', options: ['36', '49', '64', '81'], answer: 2, explanation: '8 行乘以 8 列，共 64 格。' },
    { prompt: '以下哪一种不是哺乳动物？', options: ['鲸', '蝙蝠', '企鹅', '海豚'], answer: 2, explanation: '企鹅属于鸟类。' },
    { prompt: '把 1 到 10 的整数相加，结果是多少？', options: ['45', '50', '55', '60'], answer: 2, explanation: '首尾配对，每对 11，共 5 对。' },
    { prompt: '“画蛇添足”通常用来形容什么？', options: ['坚持不懈', '多此一举', '团结协作', '胆大心细'], answer: 1, explanation: '比喻做多余的事，反而弄巧成拙。' },
    { prompt: '一副不含大小王的标准扑克牌有多少张？', options: ['48', '50', '52', '54'], answer: 2, explanation: '4 种花色，每种 13 张，共 52 张。' },
    { prompt: '地球绕太阳公转一周约为多久？', options: ['一天', '一个月', '一年', '十年'], answer: 2, explanation: '约 365.24 天。' },
    { prompt: '计算机中一个字节通常包含多少位？', options: ['2', '4', '8', '16'], answer: 2, explanation: '一个字节（Byte）通常为 8 位（bit）。' },
  ],
  cards: [
    { type: 'color', durationSec: 8, points: SCORE_PER_ANSWER },
    { type: 'suit', durationSec: 8, points: SCORE_PER_ANSWER },
    { type: 'rank', durationSec: 8, points: SCORE_PER_ANSWER },
  ],
  cardFlow: 'progressive',
  contentReviewed: false,
  motionValidated: false,
  motionThreshold: 8,
  shakePrecisionMs: 100,
  minShakeIntervalMs: 160,
});

// Existing match configs stay immutable. Only future matches use the updated flow.
export function progressiveConfig(config: GameConfig): GameConfig {
  if (config.cardFlow === 'progressive') return config;
  const defaults = defaultConfig();
  return {
    ...config,
    cardFlow: 'progressive',
    cards: defaults.cards.map(spec => ({ ...(config.cards.find(old => old.type === spec.type) ?? spec), type: spec.type })),
    contentReviewed: false,
  };
}
