export type GameKind = 'quiz' | 'shake' | 'cards';
export type InputMode = 'motion' | 'click' | 'simulation';
export type RoundStatus = 'ready' | 'countdown' | 'open' | 'locked' | 'revealed' | 'void' | 'interrupted';
export type MatchStatus = 'ready' | 'running' | 'interrupted' | 'finished' | 'awarded' | 'void';
export const SCORE_PER_ANSWER = 10;
export interface Question {
  prompt: string;
  options: string[];
  answer: number;
  explanation: string;
  input?: 'choice' | 'text';
  image?: string;
  acceptedAnswers?: string[];
}
export interface CardSpec { type: 'color' | 'suit' | 'size' | 'rank'; durationSec: number; points: number }
export const CARD_COUNT = 2;
export const CARD_STAGES = ['color', 'suit', 'rank'] as const;
export type CardStage = typeof CARD_STAGES[number];
export const CARD_STAGE_TITLES: Record<CardStage, string> = { color: '红黑', suit: '花色', rank: '点数' };
export interface GameConfig {
  quiz: Question[];
  quizDurationSec: number;
  quizPoints?: number;
  quizFlow?: 'first-correct' | 'timed';
  cards: CardSpec[];
  cardFlow?: 'progressive';
  contentReviewed: boolean;
  motionValidated: boolean;
  motionThreshold: number;
  shakePrecisionMs: number;
  minShakeIntervalMs: number;
}
export interface Card { suit: number; rank: number }
export interface Ranking {
  participantId: string;
  nickname: string;
  shortId: string;
  avatar: number;
  rank: number;
  score: number;
  correct: number;
  timeMs: number;
  receiveSeq: number | null;
  eligible: boolean;
  hasAward: boolean;
  inputMode: InputMode | null;
}
export interface Prize {
  id: string; participantId: string; nickname: string; shortId: string;
  tier: number; matchId: string | null; claimedAt: number | null;
}
export interface PublicRound {
  id: string; index: number; status: RoundStatus;
  openedAt: number | null; deadline: number | null;
  prompt: string; options: string[]; points: number;
  input?: 'choice' | 'text'; image?: string; correctText?: string;
  myTextAnswer?: string; myTextCorrect?: boolean;
  base?: Card; answer?: number; card?: Card; explanation?: string;
  cardProgress?: {
    cardIndex: number; cardCount: number; stage: CardStage; stageIndex: number; selected: boolean;
    color?: 'red' | 'black'; suit?: number; availablePicks?: number[];
  };
  submitted: number; myAnswer?: number; myCount?: number;
}
export interface PublicMatch {
  id: string; kind: GameKind; slot: number | null; practice: boolean; status: MatchStatus;
  rosterCount: number; roundCount: number; round: PublicRound | null;
  rankings: Ranking[]; title: string;
  quizFlow?: 'first-correct' | 'timed';
  lastQuizResult?: {
    roundId: string; index: number; correctText: string; skipped: boolean; points: number;
    winner?: { participantId: string; nickname: string; shortId: string };
  };
}
export interface Snapshot {
  serverTime: number;
  activity: { id: string; code: string; name: string; theme: string; rehearsal: boolean;
    joinOpen: boolean; active: boolean; revision: number; nextSlot: number; ended: boolean };
  counts: { admitted: number; online: number; ready: number; formal: number };
  config: Pick<GameConfig, 'motionThreshold' | 'minShakeIntervalMs' | 'shakePrecisionMs' | 'motionValidated'>;
  match: PublicMatch | null;
  history: { id: string; title: string; status: MatchStatus }[];
  prizes: Prize[];
  me?: { id: string; nickname: string; shortId: string; avatar: number; ready: boolean;
    mode: InputMode; inRoster: boolean; award: Prize | null };
  hostLock?: { mine: boolean; owner: string | null; expiresAt: number };
}
export const GAME_TITLES: Record<GameKind, string> = {
  quiz: '欢乐答题赛', shake: '摇一摇冲刺', cards: '幸运翻牌',
};
export const AVATARS = ['🐼', '🦊', '🐯', '🐸', '🐨', '🐰', '🦁', '🐧'];
export const MATCH_PLAN: GameKind[] = ['quiz', 'shake', 'cards', 'cards'];
export const PRIZE_PLAN: number[][] = [[2, 3, 3, 3, 3], [2, 3, 3, 3, 3], [1, 2, 3], [1, 2, 3]];
