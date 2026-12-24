import type { Question } from './types.js';
import { pictureQuestions } from './quiz.js';

// This catalog is used only by the administrator preview/configuration workflow.
// Runtime snapshots must continue to project questions through Engine.snapshot.
export const WORKPLACE_QUIZ_PACK = {
  id: 'workplace-v1',
  title: '打工人快乐局',
  summary: '6 道职场热词 + 2 道电影 + 1 道品牌 + 1 道成语',
  questions: [
    {
      category: '职场热词', difficulty: '中等',
      prompt: '看图猜一个四字职场热词',
      image: '/quiz-images/workplace-v1/01.svg',
      acceptedAnswers: ['精神内耗', '精神內耗'],
      explanation: '两个自己在脑海里拔河，精力在反复纠结中被消耗。',
      sourceNote: '原创 SVG 线索插画。',
    },
    {
      category: '职场热词', difficulty: '中等',
      prompt: '看图猜一个四字职场热词',
      image: '/quiz-images/workplace-v1/02.svg',
      acceptedAnswers: ['精神离职', '精神離職'],
      explanation: '人还坐在工位，另一个自己已经拎包走出了办公室。',
      sourceNote: '原创 SVG 线索插画。',
    },
    {
      category: '职场热词', difficulty: '中等',
      prompt: '看聊天记录，猜一个四字网络热词',
      image: '/quiz-images/workplace-v1/03.svg',
      acceptedAnswers: ['已读乱回', '已讀亂回'],
      explanation: '消息看到了，但回复与对方的问题完全不在一个频道。',
      sourceNote: '原创虚构聊天插画，不含真实姓名或聊天记录。',
    },
    {
      category: '职场热词', difficulty: '中等偏难',
      prompt: '看图猜一个四字热词：这位同事提供了什么？',
      image: '/quiz-images/workplace-v1/04.svg',
      acceptedAnswers: ['情绪价值', '情緒價值'],
      explanation: '倾听、理解和鼓励，让疲惫的人重新获得情感上的支持。',
      sourceNote: '原创 SVG 线索插画。',
    },
    {
      category: '职场热词', difficulty: '热身',
      prompt: '同一个人的两种状态，猜一个两字职场热词',
      image: '/quiz-images/workplace-v1/05.svg',
      acceptedAnswers: ['班味', '班味儿', '班味兒'],
      explanation: '周末与工作日的状态反差：工牌、咖啡、疲惫和挥之不去的工作气息。',
      sourceNote: '原创 SVG 线索插画。',
    },
    {
      category: '职场热词', difficulty: '中等偏难',
      prompt: '看图猜一种四字职场沟通方式',
      image: '/quiz-images/workplace-v1/06.svg',
      acceptedAnswers: ['向上管理'],
      explanation: '员工主动向上沟通目标、优先级和进度，推动与上级的协作。',
      sourceNote: '原创 SVG 线索插画。',
    },
    {
      category: '电影', difficulty: '中等',
      prompt: '看场景线索猜电影名（不是原片剧照）',
      image: '/quiz-images/workplace-v1/07.svg',
      acceptedAnswers: ['楚门的世界', '楚門的世界', 'The Truman Show', 'Truman Show', '真人世界'],
      explanation: '海天尽头的阶梯、画着天空的墙，以及通往外面的出口。',
      sourceNote: '原创场景线索插画，非剧照、非海报。',
    },
    {
      category: '电影', difficulty: '中等偏难',
      prompt: '看场景线索猜电影名（不是原片剧照）',
      image: '/quiz-images/workplace-v1/08.svg',
      acceptedAnswers: ['星际穿越', '星際穿越', 'Interstellar', '星际效应', '星際效應'],
      explanation: '浅水星球上的宇航员，以及看似山脉、实际不断逼近的巨大海浪。',
      sourceNote: '原创场景线索插画，非剧照、非海报。',
    },
    {
      category: '品牌', difficulty: '中等偏难',
      prompt: '只看图形，猜一个汽车品牌',
      image: '/quiz-images/workplace-v1/09.png',
      acceptedAnswers: ['斯柯达', '斯柯達', 'Skoda', 'Škoda', '斯柯达汽车', '斯柯達汽車'],
      explanation: '这是斯柯达曾使用的飞翼箭头标志。',
      sourceNote: '斯柯达官方 Storyboard 标志历史文章中的图形；保留原图，未加品牌字样。详见题库素材说明。',
    },
    {
      category: '成语', difficulty: '中等',
      prompt: '看行进方向和目的地，猜一个四字成语',
      image: '/quiz-images/workplace-v1/10.svg',
      acceptedAnswers: ['南辕北辙', '南轅北轍'],
      explanation: '想去的地方在南方，马车却朝北方越跑越远，行动与目的相反。',
      sourceNote: '原创 SVG 线索插画。',
    },
  ],
} as const;

export function workplaceQuestions(): Question[] {
  return WORKPLACE_QUIZ_PACK.questions.map(question => ({
    input: 'text',
    prompt: question.prompt,
    image: question.image,
    acceptedAnswers: [...question.acceptedAnswers],
    explanation: question.explanation,
    options: [],
    answer: 0,
  }));
}

const builtInImages = new Set<string>([
  ...pictureQuestions().map(question => question.image!),
  ...WORKPLACE_QUIZ_PACK.questions.map(question => question.image),
]);

export function isBuiltInQuizImage(path: string) {
  return builtInImages.has(path);
}
