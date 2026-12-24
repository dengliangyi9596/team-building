import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { WORKPLACE_QUIZ_PACK, isBuiltInQuizImage, workplaceQuestions } from '../src/shared/quiz-packs.js';
import { normalizeQuizAnswer, pictureQuestions } from '../src/shared/quiz.js';

test('打工人题库包含确认的十题和 6+2+1+1 分类，不改变基础示例', () => {
  const questions = workplaceQuestions();
  assert.deepEqual(questions.map(question => question.acceptedAnswers![0]), [
    '精神内耗', '精神离职', '已读乱回', '情绪价值', '班味', '向上管理',
    '楚门的世界', '星际穿越', '斯柯达', '南辕北辙',
  ]);
  const counts = WORKPLACE_QUIZ_PACK.questions.reduce<Record<string, number>>((result, question) => {
    result[question.category] = (result[question.category] ?? 0) + 1;
    return result;
  }, {});
  assert.deepEqual(counts, { 职场热词: 6, 电影: 2, 品牌: 1, 成语: 1 });
  assert.equal(pictureQuestions().length, 8);
  assert.equal(pictureQuestions()[0].acceptedAnswers![0], '苹果');
  assert.equal(questions.every(question => question.input === 'text' && question.options.length === 0), true);
});

test('每次载入获得独立题目与别名数组，不污染其他活动或题库模板', () => {
  const first = workplaceQuestions(), second = workplaceQuestions();
  first[0].prompt = '编辑后的提示';
  first[0].acceptedAnswers!.push('测试答案');
  first.pop();
  assert.equal(second.length, 10);
  assert.notEqual(second[0].prompt, first[0].prompt);
  assert.equal(second[0].acceptedAnswers!.includes('测试答案'), false);
  assert.equal(WORKPLACE_QUIZ_PACK.questions[0].prompt, second[0].prompt);
});

test('内置题图采用精确白名单，保留旧题图且拒绝伪造目录、查询参数与外链', () => {
  for (const question of [...pictureQuestions(), ...workplaceQuestions()]) assert.equal(isBuiltInQuizImage(question.image!), true);
  for (const path of [
    '/quiz-images/workplace-v1/11.svg', '/quiz-images/workplace-v1/09.svg',
    '/quiz-images/workplace-v1/01.svg?answer=1', '/quiz-images/../secrets.svg',
    'https://example.com/image.svg', '//example.com/image.png', 'data:image/svg+xml,test',
  ]) assert.equal(isBuiltInQuizImage(path), false, path);
});

test('题库图片均为本地完整素材，SVG 不含脚本、外链或答案明文', async () => {
  for (const question of workplaceQuestions()) {
    const bytes = await readFile(resolve('web/public' + question.image));
    assert.ok(bytes.length > 500);
    if (question.image!.endsWith('.png')) {
      assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    } else {
      const svg = bytes.toString('utf8');
      assert.match(svg, /^<svg\b/);
      assert.match(svg, /<\/svg>\s*$/);
      assert.match(svg, /viewBox="0 0 800 500"/);
      assert.doesNotMatch(svg, /<script\b|<foreignObject\b|\bon\w+\s*=|(?:href|src)\s*=\s*["'](?:https?:|\/\/|data:)/i);
      for (const answer of question.acceptedAnswers!) assert.equal(svg.includes(answer), false, `题图不得带答案：${answer}`);
    }
  }
});

test('输入题别名覆盖常见书写方式，但不把泛称当作正确片名', () => {
  const pack = workplaceQuestions();
  assert.ok(pack[4].acceptedAnswers!.includes('班味儿'));
  assert.ok(pack[8].acceptedAnswers!.some(answer => normalizeQuizAnswer(answer) === normalizeQuizAnswer('ＳＫＯＤＡ')));
  assert.ok(pack[7].acceptedAnswers!.includes('星際效應'));
  assert.equal(pack[6].acceptedAnswers!.includes('真人秀'), false);
});
