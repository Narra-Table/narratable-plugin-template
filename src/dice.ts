export type RollFn = (sides: number) => number;

export interface EvalResult {
  value: number;
  expr: string;
  detail: string;
}

const MAX_RECURSION_DEPTH = 16;
const MAX_ABS_VALUE = 1_000_000_000;

export const FULLWIDTH_MAP: Record<string, string> = {
  "（": "(",
  "）": ")",
  "【": "(",
  "】": ")",
  "＋": "+",
  "－": "-",
  "＊": "*",
  "×": "*",
  "／": "/",
  "÷": "/",
  "％": "%",
  "Ｄ": "d",
  "ｄ": "d",
  "D": "d",
  "０": "0",
  "１": "1",
  "２": "2",
  "３": "3",
  "４": "4",
  "５": "5",
  "６": "6",
  "７": "7",
  "８": "8",
  "９": "9",
};

function ensureSafeInt(n: number): number {
  const v = n === 0 ? 0 : n;
  if (!Number.isSafeInteger(v) || Math.abs(v) > MAX_ABS_VALUE) {
    throw new Error("骰子表达式数值超出安全范围");
  }
  return v;
}

function normalizeExpr(raw: string, defaultSides = 100): string {
  let mapped = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    mapped += FULLWIDTH_MAP[ch] ?? ch;
  }
  mapped = mapped.replace(/\s+/g, "");
  if (mapped === "") return `1d${defaultSides}`;

  let out = "";
  let i = 0;
  while (i < mapped.length) {
    const ch = mapped[i];
    if (ch === "d") {
      const prev = i > 0 ? mapped[i - 1] : "";
      if (!prev || /[+\-*/(]/.test(prev)) {
        out += "1";
      }
      if (i + 1 < mapped.length && mapped[i + 1] === "%") {
        out += "d100";
        i += 2;
        continue;
      }
      out += "d";
      const next = i + 1 < mapped.length ? mapped[i + 1] : "";
      if (!next || /[+\-*/)]/.test(next)) {
        out += String(defaultSides);
      }
      i++;
      continue;
    }
    if (ch === "%") {
      const prev = i > 0 ? mapped[i - 1] : "";
      out += !prev || /[+\-*/(]/.test(prev) ? "1d100" : "d100";
      i++;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

type Token = { kind: "num"; n: number } | { kind: "op"; op: string } | { kind: "paren"; p: "(" | ")" };

function tokenize(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\d/.test(ch)) {
      let s = "";
      while (i < expr.length && /\d/.test(expr[i])) {
        s += expr[i++];
      }
      const n = Number(s);
      tokens.push({ kind: "num", n: ensureSafeInt(n) });
      continue;
    }
    if (ch === "(" || ch === ")") {
      tokens.push({ kind: "paren", p: ch });
      i++;
      continue;
    }
    if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "d") {
      tokens.push({ kind: "op", op: ch });
      i++;
      continue;
    }
    throw new Error(`非法骰式字符: ${ch}`);
  }
  return tokens;
}

export function evaluateDice(rawExpr: string, rollFn: RollFn, defaultSides = 100): EvalResult {
  const expr = normalizeExpr(rawExpr, defaultSides);
  const tokens = tokenize(expr);
  let pos = 0;
  let totalRolls = 0;
  let depth = 0;

  function parseAddSub(): { v: number; d: string } {
    let left = parseMulDiv();
    while (pos < tokens.length) {
      const t = tokens[pos];
      if (t.kind === "op" && (t.op === "+" || t.op === "-")) {
        pos++;
        const right = parseMulDiv();
        left = {
          v: ensureSafeInt(t.op === "+" ? left.v + right.v : left.v - right.v),
          d: `${left.d}${t.op}${right.d}`,
        };
      } else {
        break;
      }
    }
    return left;
  }

  function parseMulDiv(): { v: number; d: string } {
    let left = parseUnary();
    while (pos < tokens.length) {
      const t = tokens[pos];
      if (t.kind === "op" && (t.op === "*" || t.op === "/")) {
        pos++;
        const right = parseUnary();
        if (t.op === "/") {
          if (right.v === 0) throw new Error("除数不能为 0");
          left = { v: ensureSafeInt(Math.floor(left.v / right.v)), d: `${left.d}/${right.d}` };
        } else {
          left = { v: ensureSafeInt(left.v * right.v), d: `${left.d}*${right.d}` };
        }
      } else {
        break;
      }
    }
    return left;
  }

  function parseUnary(): { v: number; d: string } {
    const t = tokens[pos];
    if (!t) throw new Error("骰子表达式不完整");
    if (t.kind === "op" && (t.op === "+" || t.op === "-")) {
      if (++depth > MAX_RECURSION_DEPTH) {
        throw new Error("骰子表达式嵌套深度超出上限");
      }
      pos++;
      try {
        const inner = parseUnary();
        return t.op === "-" ? { v: ensureSafeInt(-inner.v), d: `-${inner.d}` } : inner;
      } finally {
        depth--;
      }
    }
    return parseDiceTerm();
  }

  function parseDiceTerm(): { v: number; d: string } {
    const left = parsePrimary();
    const t = tokens[pos];
    if (t && t.kind === "op" && t.op === "d") {
      pos++;
      const right = parsePrimary();
      const trailing = tokens[pos];
      if (trailing && trailing.kind === "op" && trailing.op === "d") {
        throw new Error("不支持链式掷骰表达式");
      }
      const count = left.v;
      const sides = right.v;
      if (!Number.isInteger(count) || count < 1 || count > 30) {
        throw new Error("单次骰子个数须在 1..30 之间");
      }
      if (!Number.isInteger(sides) || sides < 2 || sides > 100000) {
        throw new Error("骰子面数须在 2..100000 之间");
      }
      totalRolls += count;
      if (totalRolls > 50) {
        throw new Error("总掷骰次数超出单次上限");
      }
      const rolls: number[] = [];
      let sum = 0;
      for (let k = 0; k < count; k++) {
        const r = ensureSafeInt(rollFn(sides));
        rolls.push(r);
        sum = ensureSafeInt(sum + r);
      }
      return {
        v: sum,
        d: count === 1 ? `${sum}` : `(${rolls.join("+")})`,
      };
    }
    return left;
  }

  function parsePrimary(): { v: number; d: string } {
    const t = tokens[pos];
    if (!t) throw new Error("骰子表达式不完整");
    if (t.kind === "paren" && t.p === "(") {
      if (++depth > MAX_RECURSION_DEPTH) {
        throw new Error("骰子表达式嵌套深度超出上限");
      }
      pos++;
      let inner: { v: number; d: string };
      try {
        inner = parseAddSub();
      } finally {
        depth--;
      }
      const close = tokens[pos];
      if (!close || close.kind !== "paren" || close.p !== ")") {
        throw new Error("括号未闭合");
      }
      pos++;
      return { v: inner.v, d: `(${inner.d})` };
    }
    if (t.kind === "num") {
      pos++;
      return { v: t.n, d: String(t.n) };
    }
    throw new Error("无法解析骰子表达式");
  }

  const res = parseAddSub();
  if (pos !== tokens.length) {
    throw new Error("多余的表达式内容");
  }
  return { value: res.v, expr, detail: res.d };
}

export function evaluateMaxDice(rawExpr: string, defaultSides = 100): number {
  return evaluateDice(rawExpr, (sides) => sides, defaultSides).value;
}

export function rollD100WithBP(bp: number, rollFn: RollFn): { finalRoll: number; baseRoll: number; extraTens: number[] } {
  const baseRoll = rollFn(100);
  if (bp === 0) {
    return { finalRoll: baseRoll, baseRoll, extraTens: [] };
  }
  const count = Math.min(Math.abs(bp), 5);
  const units = baseRoll % 10;
  const baseTens = baseRoll === 100 ? 0 : Math.floor(baseRoll / 10);
  const extraTens: number[] = [];
  let chosenTens = baseTens;

  const toD100 = (tens: number, u: number) => (tens === 0 && u === 0 ? 100 : tens * 10 + u);

  for (let i = 0; i < count; i++) {
    // 1..10 -> 0..9 tens digit
    const tenDigit = rollFn(10) - 1;
    extraTens.push(tenDigit);
    const candidate = toD100(tenDigit, units);
    const current = toD100(chosenTens, units);
    if (bp > 0 && candidate < current) {
      chosenTens = tenDigit;
    } else if (bp < 0 && candidate > current) {
      chosenTens = tenDigit;
    }
  }

  return {
    finalRoll: toD100(chosenTens, units),
    baseRoll,
    extraTens,
  };
}
