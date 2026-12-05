import type { PluginCpi } from "../ntp";
import { evaluateDice, evaluateMaxDice, FULLWIDTH_MAP, rollD100WithBP } from "./dice";

export type { PluginCpi };

export interface ParseContext {
  roomCharacterId?: string;
}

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

export function validate(raw: unknown): boolean {
  if (!isPlainObject(raw)) return false;
  const d = raw;
  const keys = Object.keys(d);
  if (keys.length === 0) return true;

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
  const reason = input && typeof input.reason === "string" && input.reason.trim() ? ` [${input.reason.trim()}]` : "";
  const evaluated = evaluateDice(expr, (sides) => cpi.roll(sides), 100);
  const detailPart = evaluated.detail !== String(evaluated.value) ? `${evaluated.detail} = ${evaluated.value}` : `${evaluated.value}`;
  cpi.reply(`🎲 掷骰${reason}：${evaluated.expr} = ${detailPart}`);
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

export function check(input: CheckInput, cpi: PluginCpi) {
  if (!input || typeof input.skill !== "string" || !input.skill.trim()) {
    throw new Error("invalid check input");
  }
  let target: number | undefined = typeof input.target === "number" ? input.target : undefined;
  let display = input.skill.trim();
  let cocRule = 2;

  if (input.roomCharacterId) {
    const card = cpi.readCharacter(input.roomCharacterId);
    const data = normalizeCardData(card.data);
    cocRule = data.cocRule ?? 2;
    const resolved = resolveCharacterField(data, display);
    display = resolved.display;
    if (target === undefined) {
      target = resolved.value;
    }
  }

  if (target === undefined || !Number.isInteger(target)) {
    throw new Error(`未找到「${display}」数值，请绑定调查员卡或显式指定成功率`);
  }
  const bonus = typeof input.bonus === "number" && Number.isInteger(input.bonus) ? input.bonus : 0;
  const finalTarget = Math.max(0, target + bonus);
  const bp = typeof input.bp === "number" && Number.isInteger(input.bp) ? Math.max(-5, Math.min(5, input.bp)) : 0;

  const rolled = rollD100WithBP(bp, (sides) => cpi.roll(sides));
  const outcome = judgeCheck(rolled.finalRoll, finalTarget, cocRule);
  const bpDetail =
    bp === 0
      ? `D100=${rolled.finalRoll}`
      : `D100=${rolled.baseRoll} [${bp > 0 ? "奖励骰" : "惩罚骰"}:${rolled.extraTens.join(",")}] → ${rolled.finalRoll}`;

  cpi.reply(`🎯 「${display}」检定：${bpDetail} / ${finalTarget} → 【${outcome.label}】`);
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
  const card = cpi.readCharacter(input.roomCharacterId);
  const data = normalizeCardData(card.data);
  const currentSan = data.status.san;
  const checkRoll = cpi.roll(100);
  const cocRule = data.cocRule ?? 2;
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

  cpi.reply(`🧠 理智检定（${input.successLoss}/${input.failLoss}）：D100=${checkRoll}/${currentSan} 【${outcome.label}】，理智损失 ${lossDetail} 点 · ${stateNote}`);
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
): { targetAction: string; structuredInput: unknown } | null {
  if (typeof rawText !== "string") return null;
  const trimmed = rawText.trim();
  if (!trimmed.startsWith(".") && !trimmed.startsWith("。")) return null;
  const body = trimmed.slice(1).trim();
  if (!body) return null;

  const roomCharacterId = ctx && ctx.roomCharacterId ? ctx.roomCharacterId : undefined;

  // 1. .sc <success>/<fail>
  const scMatch = body.match(/^sc(?:\s+|(?=\d))([^\s/]+)\/([^\s/]+)$/i);
  if (scMatch) {
    if (!roomCharacterId) {
      throw new Error("执行 .sc 理智检定前请先切换为调查员发言身份");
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

  // 2. .st 力量70 侦查+5 hp-2
  if (/^st(?:\s|$|[^\da-zA-Z])/i.test(body)) {
    if (!roomCharacterId) {
      throw new Error("执行 .st 修改属性前请先切换为调查员发言身份");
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

  // 3. .ra / .rc（支持 2b/b2、2p/p2、b/p）
  const checkMatch = body.match(/^(r[ca])(?:([bp])(\d*)|(\d+)([bp]))?(?:\s+(.+)|([^\s\da-zA-Z].*))$/i);
  if (checkMatch) {
    let bp = 0;
    if (checkMatch[2]) {
      const n = checkMatch[3] ? parseInt(checkMatch[3], 10) : 1;
      bp += checkMatch[2].toLowerCase() === "b" ? n : -n;
    } else if (checkMatch[4]) {
      const n = parseInt(checkMatch[4], 10);
      bp += checkMatch[5].toLowerCase() === "b" ? n : -n;
    }
    const restArgs = (checkMatch[6] ?? checkMatch[7] ?? "").trim();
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
    return {
      targetAction: "coc7.check",
      structuredInput,
    };
  }
  if (/^r[ca](?:[bp]\d*|\d+[bp])?$/i.test(body)) {
    throw new Error("格式示例：.ra 侦查 或 .ra 侦查 60");
  }

  // 4. .r / .rd（不含 .rh；暗骰统一由宿主帷幕控制）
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
