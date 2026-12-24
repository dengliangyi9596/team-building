import type { Question } from './types.js';

// No fuzzy matching: only normalized exact answers and explicitly configured aliases.
export function normalizeQuizAnswer(value: string) {
  return value.normalize('NFKC').replace(/\s+/gu, '').toLocaleLowerCase('en-US');
}

export function pictureQuestions(): Question[] {
  const names = [['苹果'], ['香蕉'], ['西瓜'], ['葡萄'], ['梨', '梨子'], ['橘子', '桔子', '橘'], ['雨伞', '伞'], ['自行车', '单车', '脚踏车']];
  return names.map((acceptedAnswers, index) => ({
    input: 'text', prompt: index < 6 ? '看图猜一种水果' : '看图猜物品名称',
    image: `/quiz-images/${String(index + 1).padStart(2, '0')}.svg`,
    acceptedAnswers, options: [], answer: 0, explanation: '',
  }));
}
