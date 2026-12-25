import type { NarrowAudience, ParseContext, ParseResult, PluginCpi } from "../ntp";
import { evaluateDice, evaluateMaxDice, FULLWIDTH_MAP, rollD100WithBP } from "./dice";

export type { NarrowAudience, ParseContext, ParseResult, PluginCpi };

export interface Coc7Stats {
  str: number;
  con: number;
  siz: number;
  dex: number;
  app: number;
  int: number;
  pow: number;
  edu: number;
  luck: number;
}

export interface Coc7Status {
  hp: number;
  maxHp: number;
  mp: number;
  maxMp: number;
  san: number;
  maxSan: number;
}

export interface Coc7CharacterData {
  basic?: Record<string, string>;
  stats: Coc7Stats;
  status: Coc7Status;
  skills: Record<string, number>;
  cocRule?: number;
}

export interface Coc7DiceMaidData {
  copywriting: Record<string, string[]>;
  description?: string;
}

export const COC_RULE_STATE_KEY = "rule";

export const COC_RULE_LABELS: Record<number, string> = {
  0: "规则书（出1大成功，不满50出96-100/满50出100大失败）",
  1: "房规1（不满50出1/满50出1-5大成功，不满50出96-100/满50出100大失败）",
  2: "常用房规（1-5且成功为大成功，96-100且失败为大失败）",
  3: "极端房规（1-5大成功，96-100大失败）",
  4: "困难房规（1-5且≤1/10大成功，不满50出96+1/10/满50出100大失败）",
  5: "极限房规（1-2且≤1/5大成功，不满50出96-100/满50出99-100大失败）",
};

const MAX_COPYWRITING_KEYS = 64;
const MAX_COPYWRITING_KEY_LEN = 64;
const MAX_COPYWRITING_LINES_PER_KEY = 32;
const MAX_COPYWRITING_LINE_LEN = 500;
const MAX_COPYWRITING_DESC_LEN = 500;

export const ABILITY_ALIASES: Record<string, string> = {
  str: "str",
  力量: "str",
  con: "con",
  体质: "con",
  siz: "siz",
  体型: "siz",
  dex: "dex",
  敏捷: "dex",
  app: "app",
  外貌: "app",
  int: "int",
  智力: "int",
  灵感: "int",
  pow: "pow",
  意志: "pow",
  edu: "edu",
  教育: "edu",
  知识: "edu",
  luck: "luck",
  幸运: "luck",
  运气: "luck",
  hp: "hp",
  体力: "hp",
  生命: "hp",
  生命值: "hp",
  maxhp: "maxHp",
  hpm: "maxHp",
  最大生命值: "maxHp",
  mp: "mp",
  魔法: "mp",
  魔法值: "mp",
  maxmp: "maxMp",
  mpm: "maxMp",
  魔法值上限: "maxMp",
  san: "san",
  理智: "san",
  理智值: "san",
  san值: "san",
  maxsan: "maxSan",
  sanm: "maxSan",
  理智上限: "maxSan",
  cm: "克苏鲁神话",
  克苏鲁: "克苏鲁神话",
  信用: "信用评级",
  信誉: "信用评级",
  计算机: "计算机使用",
  电脑: "计算机使用",
  图书馆: "图书馆使用",
  驾驶: "汽车驾驶",
  汽车: "汽车驾驶",
  开锁: "锁匠",
  撬锁: "锁匠",
  领航: "导航",
  重型机械: "操作重型机械",
  侦察: "侦查",
  手枪: "射击(手枪)",
  步枪: "射击(步枪/霰弹枪)",
  霰弹枪: "射击(步枪/霰弹枪)",
};

export const STAT_LABELS: Record<string, string> = {
  str: "力量",
  con: "体质",
  siz: "体型",
  dex: "敏捷",
  app: "外貌",
  int: "智力",
  pow: "意志",
  edu: "教育",
  luck: "幸运",
  hp: "HP",
  maxHp: "HP上限",
  mp: "MP",
  maxMp: "MP上限",
  san: "SAN",
  maxSan: "SAN上限",
};

const STAT_KEYS: (keyof Coc7Stats)[] = ["str", "con", "siz", "dex", "app", "int", "pow", "edu", "luck"];
const STATUS_KEYS: (keyof Coc7Status)[] = ["hp", "maxHp", "mp", "maxMp", "san", "maxSan"];

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  return Object.prototype.toString.call(v) === "[object Object]";
}

function isBoundedInt(v: unknown, min: number, max: number): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
}

function readSpaceCocRule(cpi: PluginCpi): { revision: string; cocRule?: number } {
  if (!cpi || typeof cpi.readSpaceState !== "function") {
    return { revision: "0" };
  }
  try {
    const state = cpi.readSpaceState(COC_RULE_STATE_KEY);
    if (!state) {
      return { revision: "0" };
    }
    const revision = typeof state.revision === "string" && state.revision ? state.revision : "0";
    const cocRule = isPlainObject(state.data) && isBoundedInt(state.data.cocRule, 0, 5) ? state.data.cocRule : undefined;
    return cocRule !== undefined ? { revision, cocRule } : { revision };
  } catch {
    return { revision: "0" };
  }
}

export function parseWeightedLine(raw: string): { weight: number; text: string } {
  const m = raw.match(/^::(\d+)::([\s\S]*)$/);
  if (!m) {
    return { weight: 1, text: raw };
  }
  const parsed = parseInt(m[1], 10);
  const weight = Number.isFinite(parsed) && parsed >= 1 ? Math.min(10000, parsed) : 1;
  return { weight, text: m[2] };
}

export function extractLastTagAndStrip(text: string): { text: string; tag?: string } {
  const re = /#([^#\s]{1,32})#/g;
  let lastTag: string | undefined;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    lastTag = m[1];
  }
  const clean = text.replace(/#([^#\s]{1,32})#/g, "").replace(/[ \t]+\n/g, "\n").trim();
  return lastTag !== undefined ? { text: clean, tag: lastTag } : { text: clean };
}

function readBotCopywriting(cpi: PluginCpi): Record<string, string[]> | null {
  if (!cpi || typeof cpi.readBotCard !== "function") {
    return null;
  }
  try {
    const card = cpi.readBotCard();
    if (!card || !isPlainObject(card.data) || !isPlainObject(card.data.copywriting)) {
      return null;
    }
    return card.data.copywriting as Record<string, string[]>;
  } catch {
    return null;
  }
}

function pickCopywritingLine(cpi: PluginCpi, eventKey: string): string | null {
  const cw = readBotCopywriting(cpi);
  if (!cw) return null;
  const rawLines = cw[eventKey];
  if (!Array.isArray(rawLines) || rawLines.length === 0) return null;

  const entries: { weight: number; text: string }[] = [];
  for (const raw of rawLines) {
    if (typeof raw !== "string") continue;
    const parsed = parseWeightedLine(raw);
    if (parsed.text.trim().length === 0) continue;
    entries.push(parsed);
  }
  if (entries.length === 0) return null;
  if (entries.length === 1) return entries[0].text;

  let totalWeight = 0;
  for (const entry of entries) {
    totalWeight += entry.weight;
  }
  if (totalWeight <= 1) return entries[0].text;

  const draw = cpi.roll(totalWeight);
  let acc = 0;
  for (const entry of entries) {
    acc += entry.weight;
    if (draw <= acc) {
      return entry.text;
    }
  }
  return entries[entries.length - 1].text;
}

function replyWithCopywriting(
  cpi: PluginCpi,
  neutralFact: string,
  eventKey: string | null,
  fallbackTag?: string,
): void {
  let combined = neutralFact;
  if (eventKey !== null) {
    const flavor = pickCopywritingLine(cpi, eventKey);
    if (flavor !== null && flavor.trim().length > 0) {
      combined = `${neutralFact}\n${flavor}`;
    }
  }
  const { text: cleanText, tag: extractedTag } = extractLastTagAndStrip(combined);
  const finalTag = extractedTag ?? fallbackTag;
  if (finalTag) {
    cpi.reply(cleanText, finalTag);
  } else {
    cpi.reply(cleanText);
  }
}

function validateDiceMaidData(d: Record<string, unknown>, keys: string[]): boolean {
  const allowedTop = new Set(["copywriting", "description"]);
  for (const k of keys) {
    if (!allowedTop.has(k)) return false;
  }
  if (!isPlainObject(d.copywriting)) return false;
  const cwKeys = Object.keys(d.copywriting);
  if (cwKeys.length > MAX_COPYWRITING_KEYS) return false;
  for (const k of cwKeys) {
    if (k.length === 0 || k.length > MAX_COPYWRITING_KEY_LEN) return false;
    const arr = d.copywriting[k];
    if (!Array.isArray(arr) || arr.length > MAX_COPYWRITING_LINES_PER_KEY) return false;
    for (const line of arr) {
      if (typeof line !== "string" || line.length === 0 || line.length > MAX_COPYWRITING_LINE_LEN) {
        return false;
      }
    }
  }
  if (d.description !== undefined) {
    if (typeof d.description !== "string" || d.description.length > MAX_COPYWRITING_DESC_LEN) {
      return false;
    }
  }
  return true;
}

export function validate(raw: unknown): boolean {
  if (!isPlainObject(raw)) return false;
  const d = raw;
  const keys = Object.keys(d);
  if (keys.length === 0) return true;

  if (Object.prototype.hasOwnProperty.call(d, "copywriting")) {
    return validateDiceMaidData(d, keys);
  }

  const allowedTop = new Set(["basic", "stats", "status", "skills", "cocRule"]);
  for (const k of keys) {
    if (!allowedTop.has(k)) return false;
  }

  if (!isPlainObject(d.stats)) return false;
  if (Object.keys(d.stats).length !== STAT_KEYS.length) return false;
  for (const k of STAT_KEYS) {
    if (!isBoundedInt(d.stats[k], 0, 999)) return false;
  }

  if (!isPlainObject(d.status)) return false;
  if (Object.keys(d.status).length !== STATUS_KEYS.length) return false;
  for (const k of STATUS_KEYS) {
    if (!isBoundedInt(d.status[k], 0, 999)) return false;
  }

  if (!isPlainObject(d.skills)) return false;
  const skillKeys = Object.keys(d.skills);
  if (skillKeys.length > 128) return false;
  for (const k of skillKeys) {
    if (k.length === 0 || k.length > 64 || !isBoundedInt(d.skills[k], 0, 999)) return false;
  }

  if (d.basic !== undefined) {
    if (!isPlainObject(d.basic)) return false;
    const basicKeys = Object.keys(d.basic);
    if (basicKeys.length > 24) return false;
    for (const k of basicKeys) {
      const val = d.basic[k];
      if (k.length === 0 || k.length > 64 || typeof val !== "string" || val.length > 500) {
        return false;
      }
    }
  }

  if (d.cocRule !== undefined && !isBoundedInt(d.cocRule, 0, 5)) {
    return false;
  }
  return true;
}

export function normalizeCardData(raw: unknown): Coc7CharacterData {
  const d = isPlainObject(raw) ? raw : {};
  const rawStats = isPlainObject(d.stats) ? d.stats : {};
  const rawStatus = isPlainObject(d.status) ? d.status : {};
  const rawSkills = isPlainObject(d.skills) ? d.skills : {};

  const stats = {} as Coc7Stats;
  for (const k of STAT_KEYS) {
    stats[k] = isBoundedInt(rawStats[k], 0, 999) ? rawStats[k] : 0;
  }

  const status = {} as Coc7Status;
  for (const k of STATUS_KEYS) {
    status[k] = isBoundedInt(rawStatus[k], 0, 999) ? rawStatus[k] : 0;
  }

  const skills: Record<string, number> = {};
  for (const k of Object.keys(rawSkills)) {
    if (k.length > 0 && k.length <= 64 && isBoundedInt(rawSkills[k], 0, 999)) {
      skills[k] = rawSkills[k];
    }
  }

  const cocRule = isBoundedInt(d.cocRule, 0, 5) ? d.cocRule : 2;

  const out: Coc7CharacterData = {
    stats,
    status,
    skills,
    cocRule,
  };

  if (isPlainObject(d.basic)) {
    const basic: Record<string, string> = {};
    for (const k of Object.keys(d.basic)) {
      const v = d.basic[k];
      if (k.length > 0 && k.length <= 64 && typeof v === "string" && v.length <= 500) {
        basic[k] = v;
      }
    }
    out.basic = basic;
  }

  return out;
}

export function computeDerived(stats: Coc7Stats): { db: string; build: number } {
  const sum = stats.str + stats.siz;
  if (sum < 65) return { db: "-2", build: -2 };
  if (sum < 85) return { db: "-1", build: -1 };
  if (sum < 125) return { db: "0", build: 0 };
  if (sum < 165) return { db: "+1d4", build: 1 };
  if (sum < 205) return { db: "+1d6", build: 2 };
  const extra = Math.floor((sum - 205) / 80) + 2;
  return { db: `+${extra}d6`, build: extra + 1 };
}

export function judgeCheck(
  roll: number,
  target: number,
  cocRule = 2,
): { level: "critical" | "extreme" | "hard" | "regular" | "failure" | "fumble"; label: string; success: boolean } {
  const extreme = Math.floor(target / 5);
  const hard = Math.floor(target / 2);
  const baseSuccess = roll <= target;

  let isCritical = false;
  let isFumble = false;

  switch (cocRule) {
    case 0: // CoC7th 规则书
      isCritical = roll === 1;
      isFumble = target < 50 ? roll >= 96 : roll === 100;
      break;
    case 1: // 不满50出1大成功，满50出1-5大成功
      isCritical = target < 50 ? roll === 1 : roll <= 5;
      isFumble = target < 50 ? roll >= 96 : roll === 100;
      break;
    case 2: // 常用房规：1-5且<=target大成功，96-100且>target大失败
      isCritical = roll <= 5 && baseSuccess;
      isFumble = roll >= 96 && !baseSuccess;
      break;
    case 3: // 极端房规：1-5大成功，96-100大失败
      isCritical = roll <= 5;
      isFumble = roll >= 96;
      break;
    case 4: // 困难房规
      isCritical = roll <= 5 && roll <= Math.max(1, Math.floor(target / 10));
      isFumble = target < 50 ? roll >= Math.min(100, 96 + Math.floor(target / 10)) : roll === 100;
      break;
    case 5: // 极限房规
      isCritical = roll <= 2 && roll <= Math.max(1, Math.floor(target / 5));
      isFumble = target < 50 ? roll >= 96 : roll >= 99;
      break;
    default:
      isCritical = roll === 1;
      isFumble = roll === 100;
  }

  if (isCritical) return { level: "critical", label: "大成功", success: true };
  if (isFumble) return { level: "fumble", label: "大失败", success: false };
  if (roll <= extreme && target >= 5) return { level: "extreme", label: "极难成功", success: true };
  if (roll <= hard && target >= 2) return { level: "hard", label: "困难成功", success: true };
  if (baseSuccess) return { level: "regular", label: "常规成功", success: true };
  return { level: "failure", label: "失败", success: false };
}

function resolveCharacterField(data: Coc7CharacterData, rawName: string): { display: string; value: number | undefined } {
  const key = ABILITY_ALIASES[rawName.toLowerCase()] ?? ABILITY_ALIASES[rawName] ?? rawName;
  if (STAT_KEYS.includes(key as keyof Coc7Stats)) {
    return { display: STAT_LABELS[key] ?? rawName, value: data.stats[key as keyof Coc7Stats] };
  }
  if (STATUS_KEYS.includes(key as keyof Coc7Status)) {
    return { display: STAT_LABELS[key] ?? rawName, value: data.status[key as keyof Coc7Status] };
  }
  if (Object.prototype.hasOwnProperty.call(data.skills, key)) {
    return { display: key, value: data.skills[key] };
  }
  if (Object.prototype.hasOwnProperty.call(data.skills, rawName)) {
    return { display: rawName, value: data.skills[rawName] };
  }
  return { display: key, value: undefined };
}

export function character(input: { roomCharacterId: string }, cpi: PluginCpi) {
  if (!input || typeof input.roomCharacterId !== "string" || !input.roomCharacterId) {
    throw new Error("missing roomCharacterId");
  }
  const card = cpi.readCharacter(input.roomCharacterId);
  const data = normalizeCardData(card.data);
  return {
    roomCharacterId: card.roomCharacterId,
    revision: card.revision,
    data,
    derived: computeDerived(data.stats),
  };
}

export function describeRoll(input: { expr?: string; reason?: string }): string {
  const expr = (input && typeof input.expr === "string" && input.expr.trim()) || "1d100";
  const reason = input && typeof input.reason === "string" && input.reason.trim() ? `（${input.reason.trim()}）` : "";
  return `掷骰 ${expr}${reason}`.slice(0, 500);
}

export function roll(input: { expr?: string; reason?: string }, cpi: PluginCpi) {
  const expr = (input && typeof input.expr === "string" && input.expr.trim()) || "1d100";
  const rawReason = input && typeof input.reason === "string" ? input.reason.trim() : "";
  const reasonSuffix = rawReason ? ` [${rawReason}]` : "";
  const evaluated = evaluateDice(expr, (sides) => cpi.roll(sides), 100);
  const detailPart = evaluated.detail !== String(evaluated.value) ? `${evaluated.detail} = ${evaluated.value}` : `${evaluated.value}`;
  const neutralFact = `🎲 掷骰${reasonSuffix}：${evaluated.expr} = ${detailPart}`;
  const eventKey = cpi.canWriteShared() ? "掷骰" : null;
  replyWithCopywriting(cpi, neutralFact, eventKey);
  return { expr: evaluated.expr, value: evaluated.value, detail: evaluated.detail };
}

export interface CheckInput {
  roomCharacterId?: string;
  expectedRevision?: string;
  skill: string;
  target?: number;
  bonus?: number;
  bp?: number;
}

export function describeCheck(input: CheckInput): string {
  if (!input || typeof input.skill !== "string" || !input.skill.trim()) {
    throw new Error("missing skill");
  }
  const bpText =
    typeof input.bp === "number" && input.bp !== 0
      ? input.bp > 0
        ? `（奖励骰×${input.bp}）`
        : `（惩罚骰×${Math.abs(input.bp)}）`
      : "";
  const modText =
    typeof input.bonus === "number" && input.bonus !== 0
      ? input.bonus > 0
        ? `+${input.bonus}`
        : `${input.bonus}`
      : "";
  return `发起「${input.skill.trim()}${modText}」检定${bpText}`.slice(0, 500);
}

const CHECK_COPYWRITING_KEYS: Record<"critical" | "extreme" | "hard" | "regular" | "failure" | "fumble", string> = {
  critical: "大成功",
  extreme: "极难成功",
  hard: "困难成功",
  regular: "常规成功",
  failure: "失败",
  fumble: "大失败",
};

const CHECK_MOOD_LABELS: Record<"critical" | "extreme" | "hard" | "regular" | "failure" | "fumble", string> = {
  critical: "大成功",
  extreme: "成功",
  hard: "成功",
  regular: "成功",
  failure: "失败",
  fumble: "大失败",
};

export function check(input: CheckInput, cpi: PluginCpi) {
  if (!input || typeof input.skill !== "string" || !input.skill.trim()) {
    throw new Error("invalid check input");
  }
  const spaceRule = readSpaceCocRule(cpi);
  let target: number | undefined = typeof input.target === "number" ? input.target : undefined;
  let display = input.skill.trim();
  let cardCocRule: number | undefined;

  if (input.roomCharacterId) {
    const card = cpi.readCharacter(input.roomCharacterId);
    const data = normalizeCardData(card.data);
    cardCocRule = data.cocRule;
    const resolved = resolveCharacterField(data, display);
    display = resolved.display;
    if (target === undefined) {
      target = resolved.value;
    }
  }

  if (target === undefined || !Number.isInteger(target)) {
    throw new Error(`未找到「${display}」数值，请绑定调查员卡或显式指定成功率`);
  }
  const cocRule = spaceRule.cocRule ?? cardCocRule ?? 2;
  const bonus = typeof input.bonus === "number" && Number.isInteger(input.bonus) ? input.bonus : 0;
  const finalTarget = Math.max(0, target + bonus);
  const bp = typeof input.bp === "number" && Number.isInteger(input.bp) ? Math.max(-5, Math.min(5, input.bp)) : 0;

  const rolled = rollD100WithBP(bp, (sides) => cpi.roll(sides));
  const outcome = judgeCheck(rolled.finalRoll, finalTarget, cocRule);
  const bpDetail =
    bp === 0
      ? `D100=${rolled.finalRoll}`
      : `D100=${rolled.baseRoll} [${bp > 0 ? "奖励骰" : "惩罚骰"}:${rolled.extraTens.join(",")}] → ${rolled.finalRoll}`;

  const neutralFact = `🎯 「${display}」检定：${bpDetail} / ${finalTarget} → 【${outcome.label}】`;
  const eventKey = cpi.canWriteShared() ? CHECK_COPYWRITING_KEYS[outcome.level] : null;
  replyWithCopywriting(cpi, neutralFact, eventKey, CHECK_MOOD_LABELS[outcome.level]);
  return {
    skill: display,
    roll: rolled.finalRoll,
    target: finalTarget,
    level: outcome.level,
    success: outcome.success,
  };
}

export interface SanCheckInput {
  roomCharacterId: string;
  expectedRevision?: string;
  successLoss: string;
  failLoss: string;
}

export function describeSanCheck(input: SanCheckInput): string {
  if (!input || !input.roomCharacterId || !input.successLoss || !input.failLoss) {
    throw new Error("invalid sanCheck input");
  }
  return `发起理智检定（SC ${input.successLoss}/${input.failLoss}）`.slice(0, 500);
}

export function sanCheck(input: SanCheckInput, cpi: PluginCpi) {
  if (!input || !input.roomCharacterId || !input.successLoss || !input.failLoss) {
    throw new Error("invalid sanCheck input");
  }
  const spaceRule = readSpaceCocRule(cpi);
  const card = cpi.readCharacter(input.roomCharacterId);
  const data = normalizeCardData(card.data);
  const currentSan = data.status.san;
  const checkRoll = cpi.roll(100);
  const cocRule = spaceRule.cocRule ?? data.cocRule ?? 2;
  const outcome = judgeCheck(checkRoll, currentSan, cocRule);
  const expr = outcome.success ? input.successLoss : input.failLoss;

  let loss = 0;
  let lossDetail = "0";
  if (outcome.level === "fumble") {
    loss = Math.max(0, evaluateMaxDice(expr, 6));
    lossDetail = `${expr}(大失败取满)=${loss}`;
  } else {
    const ev = evaluateDice(expr, (sides) => cpi.roll(sides), 6);
    loss = Math.max(0, ev.value);
    lossDetail = ev.detail !== String(loss) ? `${ev.detail}=${loss}` : `${loss}`;
  }

  const nextSan = Math.max(0, currentSan - loss);
  let persisted = false;
  if (cpi.canWriteShared() && loss > 0) {
    const nextData: Coc7CharacterData = {
      ...data,
      status: {
        ...data.status,
        san: nextSan,
      },
    };
    cpi.writeCharacter(card.roomCharacterId, input.expectedRevision ?? card.revision, nextData);
    persisted = true;
  }

  const stateNote = persisted
    ? `SAN：${currentSan} → ${nextSan}${loss >= 5 ? "（单次损失≥5，注意潜在临时疯狂！）" : ""}`
    : loss > 0 && !cpi.canWriteShared()
      ? `应扣减 ${loss} 点 SAN（秘密帷幕下未自动改写公开角色卡）`
      : `SAN 保持 ${currentSan}`;

  const neutralFact = `🧠 理智检定（${input.successLoss}/${input.failLoss}）：D100=${checkRoll}/${currentSan} 【${outcome.label}】，理智损失 ${lossDetail} 点 · ${stateNote}`;
  const eventKey =
    outcome.level === "critical"
      ? "理智检定_大成功"
      : outcome.level === "fumble"
        ? "理智检定_大失败"
        : outcome.success
          ? "理智检定_成功"
          : "理智检定_失败";
  const mood =
    outcome.level === "critical"
      ? "大成功"
      : outcome.level === "fumble"
        ? "大失败"
        : loss >= 5
          ? "疯狂"
          : outcome.success
            ? "成功"
            : "失败";
  replyWithCopywriting(cpi, neutralFact, eventKey, mood);
  return {
    roll: checkRoll,
    previousSan: currentSan,
    loss,
    nextSan,
    persisted,
    level: outcome.level,
  };
}

export interface StChange {
  op: "set" | "add";
  value: number;
}

export interface StInput {
  roomCharacterId: string;
  expectedRevision?: string;
  changes: Record<string, StChange>;
}

export function describeSt(input: StInput): string {
  if (!input || !input.roomCharacterId || !isPlainObject(input.changes)) {
    throw new Error("invalid st input");
  }
  const entries = Object.keys(input.changes);
  if (entries.length === 0 || entries.length > 32) {
    throw new Error("empty st changes");
  }
  const summary = entries
    .slice(0, 6)
    .map((k) => {
      const c = input.changes[k];
      const label = STAT_LABELS[ABILITY_ALIASES[k.toLowerCase()] ?? ABILITY_ALIASES[k] ?? k] ?? k;
      if (c.op === "add") {
        return `${label}${c.value >= 0 ? "+" : ""}${c.value}`;
      }
      return `${label}=${c.value}`;
    })
    .join("，");
  return `调整调查员属性状态：${summary}${entries.length > 6 ? "…" : ""}`.slice(0, 500);
}

const MAX_STATUS_KEYS = new Set<keyof Coc7Status>(["maxHp", "maxMp", "maxSan"]);

export function st(input: StInput, cpi: PluginCpi) {
  if (!input || !input.roomCharacterId || !isPlainObject(input.changes)) {
    throw new Error("invalid st input");
  }
  const rawEntries = Object.keys(input.changes);
  if (rawEntries.length === 0 || rawEntries.length > 32) {
    throw new Error("st 变更项数量须在 1..32 之间");
  }
  if (!cpi.canWriteShared()) {
    throw new Error("秘密受众下不能直接修改共享角色卡");
  }
  const card = cpi.readCharacter(input.roomCharacterId);
  const nextData = normalizeCardData(card.data);

  const parsedEntries: { mapped: string; ch: StChange }[] = [];
  for (const rawKey of rawEntries) {
    const ch = input.changes[rawKey];
    if (!ch || (ch.op !== "set" && ch.op !== "add") || !Number.isInteger(ch.value) || !Number.isSafeInteger(ch.value)) {
      throw new Error(`非法属性变更: ${rawKey}`);
    }
    const mapped = ABILITY_ALIASES[rawKey.toLowerCase()] ?? ABILITY_ALIASES[rawKey] ?? rawKey;
    if (!mapped || mapped.length > 64) {
      throw new Error(`非法属性名称: ${rawKey}`);
    }
    parsedEntries.push({ mapped, ch });
  }

  const maxEntries = parsedEntries.filter((e) => MAX_STATUS_KEYS.has(e.mapped as keyof Coc7Status));
  const otherEntries = parsedEntries.filter((e) => !MAX_STATUS_KEYS.has(e.mapped as keyof Coc7Status));
  const touchedMax = new Set<keyof Coc7Status>();
  const logs: string[] = [];

  for (const { mapped, ch } of maxEntries) {
    const k = mapped as keyof Coc7Status;
    const oldVal = nextData.status[k];
    const newVal = Math.max(0, Math.min(999, ch.op === "add" ? oldVal + ch.value : ch.value));
    nextData.status[k] = newVal;
    touchedMax.add(k);
    logs.push(`${STAT_LABELS[k]}: ${oldVal}→${newVal}`);
  }

  for (const { mapped, ch } of otherEntries) {
    if (STAT_KEYS.includes(mapped as keyof Coc7Stats)) {
      const k = mapped as keyof Coc7Stats;
      const oldVal = nextData.stats[k];
      const newVal = Math.max(0, Math.min(999, ch.op === "add" ? oldVal + ch.value : ch.value));
      nextData.stats[k] = newVal;
      logs.push(`${STAT_LABELS[k]}: ${oldVal}→${newVal}`);
    } else if (STATUS_KEYS.includes(mapped as keyof Coc7Status)) {
      const k = mapped as keyof Coc7Status;
      const oldVal = nextData.status[k];
      let cap = 999;
      if (k === "hp" && (nextData.status.maxHp > 0 || touchedMax.has("maxHp"))) cap = nextData.status.maxHp;
      if (k === "mp" && (nextData.status.maxMp > 0 || touchedMax.has("maxMp"))) cap = nextData.status.maxMp;
      if (k === "san" && (nextData.status.maxSan > 0 || touchedMax.has("maxSan"))) cap = nextData.status.maxSan;
      const newVal = Math.max(0, Math.min(cap, ch.op === "add" ? oldVal + ch.value : ch.value));
      nextData.status[k] = newVal;
      logs.push(`${STAT_LABELS[k]}: ${oldVal}→${newVal}`);
    } else {
      const oldVal = nextData.skills[mapped] ?? 0;
      const newVal = Math.max(0, Math.min(999, ch.op === "add" ? oldVal + ch.value : ch.value));
      nextData.skills[mapped] = newVal;
      logs.push(`${mapped}: ${oldVal}→${newVal}`);
    }
  }

  const clampPairs: [keyof Coc7Status, keyof Coc7Status][] = [
    ["hp", "maxHp"],
    ["mp", "maxMp"],
    ["san", "maxSan"],
  ];
  for (const [curKey, maxKey] of clampPairs) {
    const maxVal = nextData.status[maxKey];
    const curVal = nextData.status[curKey];
    if ((maxVal > 0 || touchedMax.has(maxKey)) && curVal > maxVal) {
      nextData.status[curKey] = maxVal;
      logs.push(`${STAT_LABELS[curKey]}: ${curVal}→${maxVal}`);
    }
  }

  if (!validate(nextData)) {
    throw new Error("角色卡数据超出合法边界");
  }

  cpi.writeCharacter(card.roomCharacterId, input.expectedRevision ?? card.revision, nextData);
  cpi.reply(`📝 属性更新完成：${logs.join("，")}`);
  return { updated: logs };
}

export interface StShowInput {
  roomCharacterId: string;
  field?: string;
}

export function describeStShow(input: StShowInput): string {
  if (!input || !input.roomCharacterId) {
    throw new Error("invalid stShow input");
  }
  const field = typeof input.field === "string" ? input.field.trim() : "";
  return (field ? `查看调查员「${field}」属性` : "查看调查员属性摘要").slice(0, 500);
}

export function stShow(input: StShowInput, cpi: PluginCpi) {
  if (!input || !input.roomCharacterId) {
    throw new Error("invalid stShow input");
  }
  const card = cpi.readCharacter(input.roomCharacterId);
  const data = normalizeCardData(card.data);
  const derived = computeDerived(data.stats);
  const rawField = typeof input.field === "string" ? input.field.trim() : "";

  if (rawField) {
    const lower = rawField.toLowerCase();
    if (lower === "db" || rawField === "伤害加值") {
      cpi.reply(`📋 伤害加值 (DB)：${derived.db}`);
      return { field: "DB", value: derived.db };
    }
    if (lower === "build" || rawField === "体格") {
      cpi.reply(`📋 体格：${derived.build}`);
      return { field: "体格", value: derived.build };
    }

    const mapped = ABILITY_ALIASES[lower] ?? ABILITY_ALIASES[rawField] ?? rawField;
    const resolved = resolveCharacterField(data, rawField);
    if (resolved.value === undefined) {
      throw new Error(`未找到「${resolved.display}」属性或技能`);
    }

    if (mapped === "hp") {
      cpi.reply(`📋 HP：${data.status.hp} / ${data.status.maxHp}`);
    } else if (mapped === "mp") {
      cpi.reply(`📋 MP：${data.status.mp} / ${data.status.maxMp}`);
    } else if (mapped === "san") {
      cpi.reply(`📋 SAN：${data.status.san} / ${data.status.maxSan}`);
    } else if (STATUS_KEYS.includes(mapped as keyof Coc7Status)) {
      cpi.reply(`📋 ${resolved.display}：${resolved.value}`);
    } else {
      const hard = Math.floor(resolved.value / 2);
      const extreme = Math.floor(resolved.value / 5);
      cpi.reply(`📋 ${resolved.display}：${resolved.value}（困难 ${hard} / 极难 ${extreme}）`);
    }
    return { field: resolved.display, value: resolved.value };
  }

  const statusLine = `HP ${data.status.hp}/${data.status.maxHp} · MP ${data.status.mp}/${data.status.maxMp} · SAN ${data.status.san}/${data.status.maxSan}`;
  const statsLine = STAT_KEYS.map((k) => `${STAT_LABELS[k]}${data.stats[k]}`).join(" ");
  const skillEntries = Object.entries(data.skills).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const topSkills = skillEntries
    .slice(0, 12)
    .map(([name, val]) => `${name}${val}`)
    .join("、");
  const skillsLine =
    skillEntries.length === 0
      ? "暂无技能"
      : skillEntries.length > 12
        ? `${topSkills} 等共 ${skillEntries.length} 项`
        : topSkills;

  cpi.reply(
    `📋 调查员属性摘要\n状态：${statusLine} | DB ${derived.db} · 体格 ${derived.build}\n属性：${statsLine}\n主要技能：${skillsLine}`,
  );
  return {
    status: data.status,
    stats: data.stats,
    derived,
    skills: data.skills,
  };
}

export interface GrowthInput {
  roomCharacterId?: string;
  expectedRevision?: string;
  skill: string;
  target?: number;
}

export function describeGrowth(input: GrowthInput): string {
  if (!input || typeof input.skill !== "string" || !input.skill.trim()) {
    throw new Error("missing skill");
  }
  return `发起「${input.skill.trim()}」幕间成长检定`.slice(0, 500);
}

export function growth(input: GrowthInput, cpi: PluginCpi) {
  if (!input || typeof input.skill !== "string" || !input.skill.trim()) {
    throw new Error("invalid growth input");
  }
  const rawSkill = input.skill.trim();
  const mapped = ABILITY_ALIASES[rawSkill.toLowerCase()] ?? ABILITY_ALIASES[rawSkill] ?? rawSkill;
  if (!mapped || mapped.length > 64) {
    throw new Error(`非法技能名称: ${rawSkill}`);
  }

  let card: ReturnType<PluginCpi["readCharacter"]> | undefined;
  let data: Coc7CharacterData | undefined;
  let display = STAT_LABELS[mapped] ?? mapped;
  let currentVal: number | undefined = typeof input.target === "number" ? input.target : undefined;

  if (input.roomCharacterId) {
    card = cpi.readCharacter(input.roomCharacterId);
    data = normalizeCardData(card.data);
    const resolved = resolveCharacterField(data, rawSkill);
    display = resolved.display;
    if (currentVal === undefined) {
      currentVal = resolved.value;
    }
  }

  if (currentVal === undefined || !Number.isInteger(currentVal) || currentVal < 0 || currentVal > 999) {
    throw new Error(`未找到「${display}」数值，请绑定调查员卡或显式指定当前技能值`);
  }

  const checkRoll = cpi.roll(100);
  const success = checkRoll > currentVal || checkRoll > 95;
  if (!success) {
    const failNote = `${display} 保持 ${currentVal}`;
    const neutralFact = `📈 「${display}」幕间成长检定：D100=${checkRoll} / ${currentVal} → 【成长失败】，${failNote}`;
    replyWithCopywriting(cpi, neutralFact, "成长_失败", "失败");
    return {
      skill: display,
      roll: checkRoll,
      previousValue: currentVal,
      success: false,
      gain: 0,
      nextValue: currentVal,
      persisted: false,
    };
  }

  const gain = cpi.roll(10);
  const nextVal = Math.min(99, currentVal + gain);
  let persisted = false;

  if (card && data && cpi.canWriteShared()) {
    const nextData: Coc7CharacterData = {
      ...data,
      stats: { ...data.stats },
      status: { ...data.status },
      skills: { ...data.skills },
    };
    if (STAT_KEYS.includes(mapped as keyof Coc7Stats)) {
      nextData.stats[mapped as keyof Coc7Stats] = nextVal;
    } else if (STATUS_KEYS.includes(mapped as keyof Coc7Status)) {
      nextData.status[mapped as keyof Coc7Status] = nextVal;
    } else {
      nextData.skills[mapped] = nextVal;
    }
    if (!validate(nextData)) {
      throw new Error("角色卡数据超出合法边界");
    }
    cpi.writeCharacter(card.roomCharacterId, input.expectedRevision ?? card.revision, nextData);
    persisted = true;
  }

  const capNote = currentVal + gain > 99 ? "（上限 99）" : "";
  const stateNote = persisted
    ? `${display}：${currentVal} → ${nextVal}${capNote}`
    : card && !cpi.canWriteShared()
      ? `应成长至 ${nextVal}${capNote}（秘密帷幕下未自动改写公开角色卡）`
      : `预期新值：${nextVal}${capNote}`;

  const neutralFact = `📈 「${display}」幕间成长检定：D100=${checkRoll} / ${currentVal} → 【成长成功】，成长 1D10=${gain} · ${stateNote}`;
  replyWithCopywriting(cpi, neutralFact, "成长_成功", "成功");
  return {
    skill: display,
    roll: checkRoll,
    previousValue: currentVal,
    success: true,
    gain,
    nextValue: nextVal,
    persisted,
  };
}

export interface MadnessEntry {
  name: string;
  detail: string;
}

export const TEMPORARY_MADNESS_TABLE: readonly MadnessEntry[] = [
  { name: "失忆", detail: "调查员只记得最后身处的安全地点，却没有任何来到这里的记忆。" },
  { name: "假性残疾", detail: "调查员陷入心理性的失明、失聪或躯体缺失感之中。" },
  { name: "暴力倾向", detail: "调查员陷入六亲不认的暴力行为，对周围的敌人与友方进行无差别攻击。" },
  { name: "偏执", detail: "调查员陷入严重的偏执妄想，认为所有人都在与自己为敌、窥视或背叛自己。" },
  { name: "人际依赖", detail: "调查员将身旁的某人误认为背景中的重要之人，并执着地维持这份关系。" },
  { name: "昏厥", detail: "调查员当场昏倒，需要等待持续时间结束后才能苏醒。" },
  { name: "逃避行为", detail: "调查员会不顾一切地试图逃离当前位置，甚至抛下同伴独自撤离。" },
  { name: "歇斯底里", detail: "调查员陷入失控的大笑、哭泣、嘶吼或惊恐等极端情绪表现。" },
  { name: "恐惧", detail: "调查员获得一项新的恐惧症状（掷 1D100 或由守秘人指定），即便恐惧源并不存在也会深信不疑。" },
  { name: "躁狂", detail: "调查员获得一项新的躁狂症状（掷 1D100 或由守秘人指定），并完全沉溺其中。" },
];

export const SUMMARY_MADNESS_TABLE: readonly MadnessEntry[] = [
  { name: "失忆", detail: "回过神来，调查员发现自己身处陌生之地并忘记了自己是谁，记忆会随时间逐渐恢复。" },
  { name: "被窃", detail: "恢复清醒后发现自己被盗，身体毫发无损；若有珍贵物品需做幸运检定，其余贵重财物自动丢失。" },
  { name: "遍体鳞伤", detail: "恢复清醒后浑身布满拳痕与瘀伤，生命值降至疯狂前的一半（不造成重伤），随身物品未被盗窃。" },
  { name: "暴力倾向", detail: "陷入强烈的暴力与破坏欲，对何人何物施暴及后果由守秘人决定，回过神时可能毫无记忆。" },
  { name: "极端信念", detail: "调查员以极端、疯狂且外显的方式去践行其背景中的思想与信念。" },
  { name: "重要之人", detail: "调查员在这段时间里不顾一切地试图接近背景中的重要之人，并为其采取极端行动。" },
  { name: "被收容", detail: "调查员在精神病院病房或警察局牢房中恢复清醒，并逐渐回想起导致自己被关押的缘由。" },
  { name: "逃避行为", detail: "恢复清醒时已身处遥远之地，可能迷失在荒野中，或正坐在开往陌生目的地的列车与长途车上。" },
  { name: "恐惧", detail: "患上新的恐惧症状（掷 1D100 或由守秘人指定），清醒后开始不惜代价避开恐惧源。" },
  { name: "躁狂", detail: "患上新的躁狂症状（掷 1D100 或由守秘人指定），并在此次疯狂发作中完全沉浸于该症状。" },
];

export interface MadnessInput {
  kind: "temporary" | "summary";
}

export function describeMadness(input: MadnessInput): string {
  if (!input || (input.kind !== "temporary" && input.kind !== "summary")) {
    throw new Error("invalid madness input");
  }
  return input.kind === "temporary" ? "抽取临时/即时疯狂症状（.ti）" : "抽取总结疯狂症状（.li）";
}

export function madness(input: MadnessInput, cpi: PluginCpi) {
  if (!input || (input.kind !== "temporary" && input.kind !== "summary")) {
    throw new Error("invalid madness input");
  }
  const roll = Math.max(1, Math.min(10, cpi.roll(10)));
  const duration = Math.max(1, Math.min(10, cpi.roll(10)));
  const isTemp = input.kind === "temporary";
  const table = isTemp ? TEMPORARY_MADNESS_TABLE : SUMMARY_MADNESS_TABLE;
  const entry = table[roll - 1];
  const unit = isTemp ? "轮" : "小时";
  const title = isTemp ? "即时疯狂症状（.ti）" : "总结疯狂症状（.li）";
  const durLabel = isTemp ? `持续 1D10=${duration} 轮` : `略过 1D10=${duration} 小时`;

  const neutralFact = `🌀 ${title}：1D10=${roll}【${entry.name}】 · ${durLabel}\n${entry.detail}`;
  replyWithCopywriting(cpi, neutralFact, isTemp ? "疯狂_临时" : "疯狂_总结", "疯狂");
  return {
    kind: input.kind,
    roll,
    name: entry.name,
    detail: entry.detail,
    duration,
    unit,
  };
}

export interface SetCocRuleInput {
  cocRule: number;
  expectedRevision?: string;
}

export function describeSetCocRule(input: SetCocRuleInput): string {
  if (!input || !isBoundedInt(input.cocRule, 0, 5)) {
    throw new Error("房规编号须为 0..5 的整数");
  }
  return `切换当前空间 CoC7 房规为规则 ${input.cocRule}`.slice(0, 500);
}

export function setCocRule(input: SetCocRuleInput, cpi: PluginCpi) {
  if (!input || !isBoundedInt(input.cocRule, 0, 5)) {
    throw new Error("房规编号须为 0..5 的整数");
  }
  if (!cpi.canWriteShared()) {
    throw new Error("秘密受众下不能修改空间房规");
  }
  if (typeof cpi.writeSpaceState !== "function") {
    throw new Error("当前宿主不支持空间房规持久化");
  }
  const cur = readSpaceCocRule(cpi);
  cpi.writeSpaceState(COC_RULE_STATE_KEY, { cocRule: input.cocRule }, input.expectedRevision ?? cur.revision);
  const label = COC_RULE_LABELS[input.cocRule] ?? `规则 ${input.cocRule}`;
  replyWithCopywriting(cpi, `⚙️ 已将当前空间 CoC7 房规切换为【规则 ${input.cocRule}】：${label}`, null);
  return {
    cocRule: input.cocRule,
    label,
  };
}

function mergeStChange(prev: StChange | undefined, next: StChange): StChange {
  if (!prev || next.op === "set") {
    return { op: next.op, value: next.value };
  }
  if (prev.op === "add") {
    return { op: "add", value: prev.value + next.value };
  }
  return { op: "set", value: Math.max(0, prev.value + next.value) };
}

function parseBpToken(tok: string): number | null {
  const m = tok.match(/^(?:([bp])(\d*)|(\d+)([bp]))$/i);
  if (!m) return null;
  if (m[1]) {
    const n = m[2] ? parseInt(m[2], 10) : 1;
    return m[1].toLowerCase() === "b" ? n : -n;
  }
  const n = parseInt(m[3], 10);
  return m[4].toLowerCase() === "b" ? n : -n;
}

function isDiceWordContinuation(rawChar: string, mappedChar: string): boolean {
  if (!rawChar) return false;
  if (mappedChar === "d" || mappedChar === "%" || mappedChar === "(" || mappedChar === ")") return false;
  if (/[\d\s+\-*/]/.test(mappedChar)) return false;
  return /[a-zA-Z\u0080-\uffff]/.test(rawChar);
}

function extractRollExprAndReason(raw: string): { expr: string; reason?: string } {
  const len = raw.length;
  let i = 0;
  let expectOperand = true;
  let parenDepth = 0;
  let lastValidEnd = 0;

  const chAt = (idx: number) => (idx < len ? (FULLWIDTH_MAP[raw[idx]] ?? raw[idx]) : "");

  while (i < len) {
    while (i < len && /\s/.test(raw[i])) i++;
    if (i >= len) break;
    const c = chAt(i);

    if (expectOperand) {
      if (c === "+" || c === "-") {
        i++;
        continue;
      }
      if (c === "(") {
        parenDepth++;
        i++;
        continue;
      }
      if (/\d/.test(c)) {
        while (i < len && /\d/.test(chAt(i))) i++;
        expectOperand = false;
        if (parenDepth === 0) lastValidEnd = i;
        continue;
      }
      if (c === "d") {
        if (isDiceWordContinuation(raw[i + 1] ?? "", chAt(i + 1))) {
          break;
        }
        i++;
        if (chAt(i) === "(") {
          expectOperand = true;
          continue;
        }
        if (chAt(i) === "%") {
          i++;
        } else {
          while (i < len && /\d/.test(chAt(i))) i++;
        }
        expectOperand = false;
        if (parenDepth === 0) lastValidEnd = i;
        continue;
      }
      if (c === "%") {
        i++;
        expectOperand = false;
        if (parenDepth === 0) lastValidEnd = i;
        continue;
      }
      break;
    } else {
      if (c === ")" && parenDepth > 0) {
        parenDepth--;
        i++;
        if (parenDepth === 0) lastValidEnd = i;
        continue;
      }
      if (c === "+" || c === "-" || c === "*" || c === "/") {
        expectOperand = true;
        i++;
        continue;
      }
      if (c === "d") {
        if (isDiceWordContinuation(raw[i + 1] ?? "", chAt(i + 1))) {
          break;
        }
        i++;
        if (chAt(i) === "(") {
          expectOperand = true;
          continue;
        }
        if (chAt(i) === "%") {
          i++;
        } else {
          while (i < len && /\d/.test(chAt(i))) i++;
        }
        if (parenDepth === 0) lastValidEnd = i;
        continue;
      }
      if (c === "%") {
        i++;
        if (parenDepth === 0) lastValidEnd = i;
        continue;
      }
      break;
    }
  }

  const remaining = raw.slice(lastValidEnd);
  const onlyDiceCharsLeft = /^[\ddDｄＤ%％+\-*/＋－＊×／÷()（）【】\s]*$/.test(remaining);
  if ((expectOperand || parenDepth > 0) && remaining.trim().length > 0 && onlyDiceCharsLeft) {
    return { expr: raw.replace(/\s+/g, "") };
  }

  if (lastValidEnd > 0) {
    const expr = raw.slice(0, lastValidEnd).replace(/\s+/g, "");
    const reason = remaining.trim() || undefined;
    return reason !== undefined ? { expr, reason } : { expr };
  }

  const reason = raw.trim() || undefined;
  return reason !== undefined ? { expr: "1d100", reason } : { expr: "1d100" };
}

export function parse(
  rawText: string,
  ctx?: ParseContext,
): ParseResult | null {
  if (typeof rawText !== "string") return null;
  const trimmed = rawText.trim();
  if (!trimmed.startsWith(".") && !trimmed.startsWith("。")) return null;
  const body = trimmed.slice(1).trim();
  if (!body) return null;

  const mentionedCharacterId =
    ctx && Array.isArray(ctx.mentionedRoomCharacterIds)
      ? ctx.mentionedRoomCharacterIds.find((id) => typeof id === "string" && id.trim().length > 0)?.trim()
      : undefined;
  const selfCharacterId =
    ctx && typeof ctx.roomCharacterId === "string" && ctx.roomCharacterId.trim().length > 0
      ? ctx.roomCharacterId.trim()
      : undefined;
  const roomCharacterId = mentionedCharacterId ?? selfCharacterId;

  // 0. .setcoc <0-5> 房间房规切换
  if (/^setcoc(?:\s|$|\d)/i.test(body)) {
    const rest = body.slice(6).trim();
    if (!/^\d+$/.test(rest)) {
      throw new Error("格式示例：.setcoc 0..5（0=规则书，1=不满50出1/满50出1-5，2=常用房规，3=极端房规，4=困难房规，5=极限房规）");
    }
    const cocRule = parseInt(rest, 10);
    if (cocRule < 0 || cocRule > 5) {
      throw new Error("房规编号须为 0..5 的整数（例如 .setcoc 0 或 .setcoc 2）");
    }
    return {
      targetAction: "coc7.setCocRule",
      structuredInput: { cocRule },
    };
  }

  // 1. .ti / .li 疯狂症状表
  if (/^ti$/i.test(body)) {
    return {
      targetAction: "coc7.madness",
      structuredInput: { kind: "temporary" },
    };
  }
  if (/^li$/i.test(body)) {
    return {
      targetAction: "coc7.madness",
      structuredInput: { kind: "summary" },
    };
  }

  // 2. .sc <success>/<fail>
  const scMatch = body.match(/^sc(?:\s+|(?=\d))([^\s/]+)\/([^\s/]+)$/i);
  if (scMatch) {
    if (!roomCharacterId) {
      throw new Error("执行 .sc 理智检定前请先切换为调查员发言身份或 @目标角色");
    }
    return {
      targetAction: "coc7.sanCheck",
      structuredInput: {
        roomCharacterId,
        successLoss: scMatch[1],
        failLoss: scMatch[2],
      },
    };
  }

  // 3. .st show [属性/技能]
  const stShowMatch = body.match(/^st\s+show(?:\s+(.+))?$/i);
  if (stShowMatch) {
    if (!roomCharacterId) {
      throw new Error("执行 .st show 查看属性前请先切换为调查员发言身份或 @目标角色");
    }
    const field = stShowMatch[1]?.trim();
    return {
      targetAction: "coc7.stShow",
      structuredInput: field ? { roomCharacterId, field } : { roomCharacterId },
    };
  }

  // 4. .st 力量70 侦查+5 hp-2
  if (/^st(?:\s|$|[^\da-zA-Z])/i.test(body)) {
    if (!roomCharacterId) {
      throw new Error("执行 .st 修改属性前请先切换为调查员发言身份或 @目标角色");
    }
    const rest = body.slice(2).replace(/\s+/g, "");
    const changes: Record<string, StChange> = {};
    const re = /([^\d+-]+)([+-]?)(\d+)/g;
    let m: RegExpExecArray | null;
    let count = 0;
    while ((m = re.exec(rest)) !== null) {
      const rawKey = m[1].trim();
      const sign = m[2];
      const num = parseInt(m[3], 10);
      if (!rawKey) continue;
      count++;
      const canonical = ABILITY_ALIASES[rawKey.toLowerCase()] ?? ABILITY_ALIASES[rawKey] ?? rawKey;
      const next: StChange =
        sign === "+" ? { op: "add", value: num } : sign === "-" ? { op: "add", value: -num } : { op: "set", value: num };
      changes[canonical] = mergeStChange(changes[canonical], next);
    }
    if (count === 0) {
      throw new Error("格式示例：.st hp-2 或 .st 侦查70");
    }
    if (Object.keys(changes).length > 32) {
      throw new Error("单次 .st 最多修改 32 项属性");
    }
    return {
      targetAction: "coc7.st",
      structuredInput: { roomCharacterId, changes },
    };
  }

  // 5. .en <技能名> [自定义值]
  const enMatch = body.match(/^en(?:\s+(.+)|([^\s\da-zA-Z].*))$/i);
  if (enMatch) {
    const restArgs = (enMatch[1] ?? enMatch[2] ?? "").trim();
    const tokens = restArgs.split(/\s+/).filter(Boolean);
    let skill = "";
    let target: number | undefined;

    for (const tok of tokens) {
      const skillVal = tok.match(/^([^\d+-]+)(\d+)$/);
      if (skillVal && !skill) {
        skill = skillVal[1];
        target = parseInt(skillVal[2], 10);
        continue;
      }
      if (/^\d+$/.test(tok)) {
        target = parseInt(tok, 10);
        continue;
      }
      if (!skill) {
        skill = tok;
      }
    }

    if (!skill) {
      throw new Error("格式示例：.en 侦查 或 .en 侦查 60");
    }
    if (!roomCharacterId && target === undefined) {
      throw new Error("未选择调查员发言身份时，请指定当前技能值（如 .en 侦查 60）");
    }
    const structuredInput: GrowthInput = { skill };
    if (roomCharacterId !== undefined) structuredInput.roomCharacterId = roomCharacterId;
    if (target !== undefined) structuredInput.target = target;
    return {
      targetAction: "coc7.growth",
      structuredInput,
    };
  }
  if (/^en$/i.test(body)) {
    throw new Error("格式示例：.en 侦查 或 .en 侦查 60");
  }

  // 6. .ra / .rc / .rah / .rch（支持 2b/b2、2p/p2、b/p 与暗骰钩子）
  const checkMatch = body.match(/^(r[ca])(h)?(?:([bp])(\d*)|(\d+)([bp]))?(?:\s+(.+)|([^\s\da-zA-Z].*))$/i);
  if (checkMatch) {
    const isHidden = Boolean(checkMatch[2]);
    let bp = 0;
    if (checkMatch[3]) {
      const n = checkMatch[4] ? parseInt(checkMatch[4], 10) : 1;
      bp += checkMatch[3].toLowerCase() === "b" ? n : -n;
    } else if (checkMatch[5]) {
      const n = parseInt(checkMatch[5], 10);
      bp += checkMatch[6].toLowerCase() === "b" ? n : -n;
    }
    const restArgs = (checkMatch[7] ?? checkMatch[8] ?? "").trim();
    const tokens = restArgs.split(/\s+/);
    let skill = "";
    let target: number | undefined;
    let bonus = 0;

    for (const tok of tokens) {
      const bpDelta = parseBpToken(tok);
      if (bpDelta !== null) {
        bp += bpDelta;
        continue;
      }
      const skillMod = tok.match(/^([^\d+-]+)([+-]\d+)$/);
      if (skillMod && !skill) {
        skill = skillMod[1];
        bonus += parseInt(skillMod[2], 10);
        continue;
      }
      const skillVal = tok.match(/^([^\d+-]+)(\d+)$/);
      if (skillVal && !skill) {
        skill = skillVal[1];
        target = parseInt(skillVal[2], 10);
        continue;
      }
      if (/^[+-]\d+$/.test(tok)) {
        bonus += parseInt(tok, 10);
        continue;
      }
      if (/^\d+$/.test(tok)) {
        target = parseInt(tok, 10);
        continue;
      }
      if (!skill) {
        skill = tok;
      }
    }

    if (!skill) {
      throw new Error("格式示例：.ra 侦查 或 .ra 侦查 60");
    }
    if (!roomCharacterId && target === undefined) {
      throw new Error("未选择调查员发言身份时，请指定检定数值（如 .ra 侦查 60）");
    }
    const structuredInput: CheckInput = { skill };
    if (roomCharacterId !== undefined) structuredInput.roomCharacterId = roomCharacterId;
    if (target !== undefined) structuredInput.target = target;
    if (bonus !== 0) structuredInput.bonus = bonus;
    if (bp !== 0) structuredInput.bp = bp;
    const result: ParseResult = {
      targetAction: "coc7.check",
      structuredInput,
    };
    if (isHidden) {
      result.narrowAudience = "self_and_kp";
    }
    return result;
  }
  if (/^r[ca]h?(?:[bp]\d*|\d+[bp])?$/i.test(body)) {
    throw new Error("格式示例：.ra 侦查 或 .ra 侦查 60");
  }

  // 7. .rh 暗骰掷骰（仅本人与 KP 可见）
  if (/^rh$/i.test(body)) {
    return {
      targetAction: "coc7.roll",
      structuredInput: { expr: "1d100" },
      narrowAudience: "self_and_kp",
    };
  }
  const rhSpaced = body.match(/^rh\s+(.*)$/i);
  if (rhSpaced) {
    return {
      targetAction: "coc7.roll",
      structuredInput: extractRollExprAndReason(rhSpaced[1].trim()),
      narrowAudience: "self_and_kp",
    };
  }
  if (/^rh/i.test(body)) {
    const rest = body.slice(2);
    const firstMapped = FULLWIDTH_MAP[rest[0]] ?? rest[0];
    const secondMapped = rest.length > 1 ? (FULLWIDTH_MAP[rest[1]] ?? rest[1]) : "";
    const isNoSpaceDiceStart =
      /[\d%+(-]/.test(firstMapped) ||
      (firstMapped === "d" && !isDiceWordContinuation(rest[1] ?? "", secondMapped));
    if (isNoSpaceDiceStart) {
      return {
        targetAction: "coc7.roll",
        structuredInput: extractRollExprAndReason(rest),
        narrowAudience: "self_and_kp",
      };
    }
  }

  // 8. .r / .rd 公开掷骰
  if (/^(?:rd|r)$/i.test(body)) {
    return { targetAction: "coc7.roll", structuredInput: { expr: "1d100" } };
  }
  const rdSpaced = body.match(/^rd\s+(.*)$/i);
  if (rdSpaced) {
    return {
      targetAction: "coc7.roll",
      structuredInput: extractRollExprAndReason(rdSpaced[1].trim()),
    };
  }
  const rSpaced = body.match(/^r\s+(.*)$/i);
  if (rSpaced) {
    return {
      targetAction: "coc7.roll",
      structuredInput: extractRollExprAndReason(rSpaced[1].trim()),
    };
  }
  if (/^r/i.test(body)) {
    const rest = body.slice(1);
    const firstMapped = FULLWIDTH_MAP[rest[0]] ?? rest[0];
    const secondMapped = rest.length > 1 ? (FULLWIDTH_MAP[rest[1]] ?? rest[1]) : "";
    const isNoSpaceDiceStart =
      /[\d%+(-]/.test(firstMapped) ||
      (firstMapped === "d" && !isDiceWordContinuation(rest[1] ?? "", secondMapped));
    if (isNoSpaceDiceStart) {
      return {
        targetAction: "coc7.roll",
        structuredInput: extractRollExprAndReason(rest),
      };
    }
  }

  return null;
}
