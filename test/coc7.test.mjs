import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

async function loadTsModule(relPath) {
  const result = await esbuild.build({
    entryPoints: [path.join(rootDir, relPath)],
    bundle: true,
    write: false,
    format: "esm",
    platform: "neutral",
    target: "es2020",
  });
  const code = result.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
  return import(dataUrl);
}

const dice = await loadTsModule("src/dice.ts");
const coc7 = await loadTsModule("src/coc7.ts");

function makeFullCard(overrides = {}) {
  return {
    basic: { occupation: "调查员", age: "26" },
    stats: { str: 60, con: 55, siz: 65, dex: 70, app: 50, int: 75, pow: 65, edu: 80, luck: 55, ...(overrides.stats ?? {}) },
    status: { hp: 12, maxHp: 12, mp: 13, maxMp: 13, san: 65, maxSan: 99, ...(overrides.status ?? {}) },
    skills: { 侦查: 70, 图书馆使用: 65, ...(overrides.skills ?? {}) },
    cocRule: overrides.cocRule ?? 2,
  };
}

function makeMockCpi({ revision = "1", data = makeFullCard(), rolls = [], canWriteShared = true } = {}) {
  let rollIdx = 0;
  const writes = [];
  const replies = [];
  let storedData = data;
  let storedRev = revision;

  return {
    writes,
    replies,
    getStoredData: () => storedData,
    cpi: {
      canWriteShared: () => canWriteShared,
      readCharacter: (roomCharacterId) => ({
        roomCharacterId,
        revision: storedRev,
        data: storedData,
      }),
      writeCharacter: (roomCharacterId, expectedRevision, nextData) => {
        writes.push({ roomCharacterId, expectedRevision, data: nextData });
        storedData = nextData;
        return true;
      },
      roll: (sides) => {
        if (rollIdx < rolls.length) {
          const val = rolls[rollIdx++];
          return typeof val === "function" ? val(sides) : val;
        }
        return Math.min(sides, 1);
      },
      reply: (text) => {
        replies.push(text);
        return true;
      },
    },
  };
}

describe("dice.ts - evaluateDice & rollD100WithBP", () => {
  it("evaluates arithmetic operations, parentheses, and fullwidth symbols", () => {
    const seq = [4, 5, 3];
    let i = 0;
    const rollFn = () => seq[i++];
    const r1 = dice.evaluateDice("(2d6 + 3) * 2 - 1d4 / 2", rollFn);
    // (4 + 5 + 3) * 2 - 3 / 2 = 24 - 1 = 23
    assert.equal(r1.value, 23);
    assert.equal(r1.expr, "(2d6+3)*2-1d4/2");

    const r2 = dice.evaluateDice("（１＋１）Ｄ（３＋３）＋４", () => 5);
    assert.equal(r2.expr, "(1+1)d(3+3)+4");
    assert.equal(r2.value, 14);

    assert.throws(() => dice.evaluateDice("10 / 0", () => 1), /除数不能为 0/);
  });

  it("treats unary +/- as lower precedence than d (-1d6 => -(1d6))", () => {
    const r1 = dice.evaluateDice("-1d6", () => 4);
    assert.equal(r1.value, -4);
    assert.equal(r1.detail, "-4");

    let n = 0;
    const vals = [2, 5];
    const r2 = dice.evaluateDice("-2d6", () => vals[n++]);
    assert.equal(r2.value, -7);
    assert.equal(r2.detail, "-(2+5)");

    const r3 = dice.evaluateDice("-d6", () => 6);
    assert.equal(r3.value, -6);

    const r4 = dice.evaluateDice("2 * -1d6", () => 3);
    assert.equal(r4.value, -6);

    const r5 = dice.evaluateDice("+1d6", () => 5);
    assert.equal(r5.value, 5);
  });

  it("rejects chained dice expressions like 2d6d4 without rolling", () => {
    let called = 0;
    const rollFn = () => {
      called++;
      return 1;
    };
    assert.throws(() => dice.evaluateDice("2d6d4", rollFn), /链式/);
    assert.equal(called, 0);
    assert.throws(() => dice.evaluateDice("d6d4", rollFn), /链式/);
    assert.throws(() => dice.evaluateDice("d%d4", rollFn), /链式/);
    assert.throws(() => dice.evaluateDice("2dd4", rollFn), /无法解析/);
  });

  it("enforces recursion depth limit and safe integer numeric bounds", () => {
    const okNested = "(".repeat(16) + "1d6" + ")".repeat(16);
    assert.equal(dice.evaluateDice(okNested, () => 3).value, 3);

    const siblingParens = Array.from({ length: 20 }, () => "(1)").join("+");
    assert.equal(dice.evaluateDice(siblingParens, () => 1).value, 20);

    const deepParens = "(".repeat(17) + "1" + ")".repeat(17);
    assert.throws(() => dice.evaluateDice(deepParens, () => 1), /嵌套深度/);

    const deepUnary = "-".repeat(17) + "1d6";
    assert.throws(() => dice.evaluateDice(deepUnary, () => 1), /嵌套深度/);

    assert.throws(() => dice.evaluateDice("9999999999999", () => 1), /安全范围/);
    assert.throws(() => dice.evaluateDice("100000 * 100000", () => 1), /安全范围/);
  });

  it("handles rollD100WithBP including 00 + 0 = 100 boundary", () => {
    // bp = 0
    assert.deepEqual(dice.rollD100WithBP(0, () => 42), {
      finalRoll: 42,
      baseRoll: 42,
      extraTens: [],
    });

    // Bonus die: base = 30 (units = 0, tens = 3), extra d10 = 1 => tenDigit = 0 => 00+0 = 100 (should NOT beat 30!)
    {
      const seq = [30, 1];
      let i = 0;
      const res = dice.rollD100WithBP(1, () => seq[i++]);
      assert.equal(res.baseRoll, 30);
      assert.deepEqual(res.extraTens, [0]);
      assert.equal(res.finalRoll, 30);
    }

    // Penalty die: base = 30 (units = 0, tens = 3), extra d10 = 1 => tenDigit = 0 => 00+0 = 100 (worse than 30 => 100!)
    {
      const seq = [30, 1];
      let i = 0;
      const res = dice.rollD100WithBP(-1, () => seq[i++]);
      assert.equal(res.baseRoll, 30);
      assert.deepEqual(res.extraTens, [0]);
      assert.equal(res.finalRoll, 100);
    }

    // Bonus die: base = 100 (units = 0, tens = 0), extra d10 = 4 => tenDigit = 3 => 30 beats 100
    {
      const seq = [100, 4];
      let i = 0;
      const res = dice.rollD100WithBP(1, () => seq[i++]);
      assert.equal(res.finalRoll, 30);
    }

    // Bonus 2 dice: base = 75 (units = 5), extra d10 = [6 (50), 1 (00 => 05)] => finalRoll = 5
    {
      const seq = [75, 6, 1];
      let i = 0;
      const res = dice.rollD100WithBP(2, () => seq[i++]);
      assert.deepEqual(res.extraTens, [5, 0]);
      assert.equal(res.finalRoll, 5);
    }
  });
});

describe("coc7.ts - validate & normalizeCardData", () => {
  it("accepts empty object {} and valid full character, rejects invalid structures", () => {
    assert.equal(coc7.validate({}), true);
    assert.equal(coc7.validate(Object.create(null)), true);
    assert.equal(coc7.validate(makeFullCard()), true);

    assert.equal(coc7.validate(null), false);
    assert.equal(coc7.validate(undefined), false);
    assert.equal(coc7.validate([]), false);
    assert.equal(coc7.validate("coc7"), false);
    assert.equal(coc7.validate(new Date()), false);

    // Incomplete non-empty object
    assert.equal(coc7.validate({ stats: { str: 50 } }), false);
    // Unknown top-level key
    assert.equal(coc7.validate({ ...makeFullCard(), extra: 1 }), false);
    // Out-of-range cocRule
    assert.equal(coc7.validate({ ...makeFullCard(), cocRule: 6 }), false);
    assert.equal(coc7.validate({ ...makeFullCard(), cocRule: -1 }), false);

    // > 128 skills rejected
    const tooManySkills = {};
    for (let i = 0; i < 129; i++) {
      tooManySkills[`技能_${i}`] = 50;
    }
    assert.equal(coc7.validate(makeFullCard({ skills: tooManySkills })), false);

    // Skill key > 64 chars rejected
    assert.equal(coc7.validate(makeFullCard({ skills: { ["a".repeat(65)]: 50 } })), false);
  });

  it("normalizes empty shell {} into valid default Coc7CharacterData and supports actions", () => {
    const norm = coc7.normalizeCardData({});
    assert.equal(coc7.validate(norm), true);
    assert.equal(norm.cocRule, 2);
    assert.deepEqual(norm.skills, {});
    assert.deepEqual(norm.stats, { str: 0, con: 0, siz: 0, dex: 0, app: 0, int: 0, pow: 0, edu: 0, luck: 0 });
    assert.deepEqual(norm.status, { hp: 0, maxHp: 0, mp: 0, maxMp: 0, san: 0, maxSan: 0 });
    assert.equal("basic" in norm, false);

    const mock = makeMockCpi({ revision: "1", data: {}, rolls: [50] });
    const queried = coc7.character({ roomCharacterId: "rc-empty" }, mock.cpi);
    assert.equal(queried.derived.db, "-2");
    assert.equal(queried.derived.build, -2);
    assert.equal(queried.data.stats.str, 0);

    // .ra on core stat works on empty card (str = 0)
    const chk = coc7.check({ roomCharacterId: "rc-empty", skill: "力量" }, mock.cpi);
    assert.equal(chk.target, 0);
    assert.equal(chk.success, false);

    // First .st on empty card persists full valid Coc7CharacterData
    coc7.st(
      {
        roomCharacterId: "rc-empty",
        changes: { str: { op: "set", value: 65 }, maxHp: { op: "set", value: 12 }, hp: { op: "set", value: 12 }, 侦查: { op: "set", value: 70 } },
      },
      mock.cpi,
    );
    assert.equal(mock.writes.length, 1);
    assert.equal(coc7.validate(mock.writes[0].data), true);
    assert.equal(mock.writes[0].data.stats.str, 65);
    assert.equal(mock.writes[0].data.status.hp, 12);
    assert.equal(mock.writes[0].data.skills["侦查"], 70);
  });
});

describe("coc7.ts - judgeCheck rules 0..5", () => {
  it("evaluates rule 0 (CoC7 rulebook)", () => {
    assert.equal(coc7.judgeCheck(1, 60, 0).level, "critical");
    assert.equal(coc7.judgeCheck(2, 60, 0).level, "extreme");
    assert.equal(coc7.judgeCheck(96, 40, 0).level, "fumble");
    assert.equal(coc7.judgeCheck(96, 50, 0).level, "failure");
    assert.equal(coc7.judgeCheck(100, 50, 0).level, "fumble");
  });

  it("evaluates rule 1 (<50 critical on 1, >=50 critical on 1..5)", () => {
    assert.equal(coc7.judgeCheck(1, 49, 1).level, "critical");
    assert.equal(coc7.judgeCheck(5, 49, 1).level, "extreme");
    assert.equal(coc7.judgeCheck(5, 50, 1).level, "critical");
    assert.equal(coc7.judgeCheck(6, 50, 1).level, "extreme");
    assert.equal(coc7.judgeCheck(96, 49, 1).level, "fumble");
    assert.equal(coc7.judgeCheck(99, 50, 1).level, "failure");
    assert.equal(coc7.judgeCheck(100, 50, 1).level, "fumble");
  });

  it("evaluates rule 2 (common house rule: 1..5 & <=target critical, 96..100 & >target fumble)", () => {
    assert.equal(coc7.judgeCheck(5, 5, 2).level, "critical");
    assert.equal(coc7.judgeCheck(5, 3, 2).level, "failure");
    assert.equal(coc7.judgeCheck(96, 95, 2).level, "fumble");
    assert.equal(coc7.judgeCheck(96, 98, 2).level, "regular");
  });

  it("evaluates rule 3 (unconditional 1..5 critical, 96..100 fumble)", () => {
    assert.equal(coc7.judgeCheck(5, 1, 3).level, "critical");
    assert.equal(coc7.judgeCheck(96, 99, 3).level, "fumble");
  });

  it("evaluates rule 4 (1..min(5, target/10) critical, <50 96+target/10 fumble else 100)", () => {
    assert.equal(coc7.judgeCheck(3, 35, 4).level, "critical");
    assert.equal(coc7.judgeCheck(4, 35, 4).level, "extreme");
    assert.equal(coc7.judgeCheck(98, 35, 4).level, "failure");
    assert.equal(coc7.judgeCheck(99, 35, 4).level, "fumble");
    assert.equal(coc7.judgeCheck(99, 60, 4).level, "failure");
    assert.equal(coc7.judgeCheck(100, 60, 4).level, "fumble");
  });

  it("evaluates rule 5 (1..min(2, target/5) critical, <50 >=96 fumble else >=99)", () => {
    assert.equal(coc7.judgeCheck(1, 5, 5).level, "critical");
    assert.equal(coc7.judgeCheck(2, 5, 5).level, "hard");
    assert.equal(coc7.judgeCheck(2, 10, 5).level, "critical");
    assert.equal(coc7.judgeCheck(96, 40, 5).level, "fumble");
    assert.equal(coc7.judgeCheck(98, 60, 5).level, "failure");
    assert.equal(coc7.judgeCheck(99, 60, 5).level, "fumble");
  });
});

describe("coc7.ts - parse", () => {
  it("parses .rh / .rch / .rah hidden roll commands with narrowAudience self_and_kp", () => {
    assert.deepEqual(coc7.parse(".rh"), {
      targetAction: "coc7.roll",
      structuredInput: { expr: "1d100" },
      narrowAudience: "self_and_kp",
    });
    assert.deepEqual(coc7.parse(".rh 1d100"), {
      targetAction: "coc7.roll",
      structuredInput: { expr: "1d100" },
      narrowAudience: "self_and_kp",
    });
    assert.deepEqual(coc7.parse(".rh1d100"), {
      targetAction: "coc7.roll",
      structuredInput: { expr: "1d100" },
      narrowAudience: "self_and_kp",
    });
    assert.deepEqual(coc7.parse(".rh 侦查"), {
      targetAction: "coc7.roll",
      structuredInput: { expr: "1d100", reason: "侦查" },
      narrowAudience: "self_and_kp",
    });
    assert.deepEqual(coc7.parse("。rh 2d6 暗骰伤害"), {
      targetAction: "coc7.roll",
      structuredInput: { expr: "2d6", reason: "暗骰伤害" },
      narrowAudience: "self_and_kp",
    });
    assert.equal(coc7.parse(".rhello"), null);

    const ctx = { roomCharacterId: "rc-1" };
    assert.deepEqual(coc7.parse(".rch 侦查", ctx), {
      targetAction: "coc7.check",
      structuredInput: { roomCharacterId: "rc-1", skill: "侦查" },
      narrowAudience: "self_and_kp",
    });
    assert.deepEqual(coc7.parse(".rah b 聆听", ctx), {
      targetAction: "coc7.check",
      structuredInput: { roomCharacterId: "rc-1", skill: "聆听", bp: 1 },
      narrowAudience: "self_and_kp",
    });
    assert.deepEqual(coc7.parse(".rch p2 闪避 55", ctx), {
      targetAction: "coc7.check",
      structuredInput: { roomCharacterId: "rc-1", skill: "闪避", target: 55, bp: -2 },
      narrowAudience: "self_and_kp",
    });
    assert.deepEqual(coc7.parse(".rah2b 侦查+10", ctx), {
      targetAction: "coc7.check",
      structuredInput: { roomCharacterId: "rc-1", skill: "侦查", bonus: 10, bp: 2 },
      narrowAudience: "self_and_kp",
    });
    assert.deepEqual(coc7.parse(".rch侦查", ctx), {
      targetAction: "coc7.check",
      structuredInput: { roomCharacterId: "rc-1", skill: "侦查" },
      narrowAudience: "self_and_kp",
    });
    assert.throws(() => coc7.parse(".rah", ctx), /格式示例/);
  });

  it("parses .r / .rd with no-space expressions and spaced arithmetic prefixes", () => {
    assert.deepEqual(coc7.parse(".r"), {
      targetAction: "coc7.roll",
      structuredInput: { expr: "1d100" },
    });
    assert.deepEqual(coc7.parse(".rd"), {
      targetAction: "coc7.roll",
      structuredInput: { expr: "1d100" },
    });
    assert.deepEqual(coc7.parse(".r1d100"), {
      targetAction: "coc7.roll",
      structuredInput: { expr: "1d100" },
    });
    assert.deepEqual(coc7.parse(".rd6"), {
      targetAction: "coc7.roll",
      structuredInput: { expr: "d6" },
    });
    assert.deepEqual(coc7.parse(".r 2d6 + 1d4 伤害"), {
      targetAction: "coc7.roll",
      structuredInput: { expr: "2d6+1d4", reason: "伤害" },
    });
    assert.deepEqual(coc7.parse(".r (1d6 + 2) * 2 重击伤害"), {
      targetAction: "coc7.roll",
      structuredInput: { expr: "(1d6+2)*2", reason: "重击伤害" },
    });
    assert.deepEqual(coc7.parse(".r 1d100 1号目标"), {
      targetAction: "coc7.roll",
      structuredInput: { expr: "1d100", reason: "1号目标" },
    });
    assert.deepEqual(coc7.parse(".r 侦查"), {
      targetAction: "coc7.roll",
      structuredInput: { expr: "1d100", reason: "侦查" },
    });
  });

  it("parses .ra / .rc with b2/2b, p2/2p, b/p bonus and penalty dice", () => {
    const ctx = { roomCharacterId: "rc-1" };

    assert.deepEqual(coc7.parse(".ra b2 侦查", ctx), {
      targetAction: "coc7.check",
      structuredInput: { roomCharacterId: "rc-1", skill: "侦查", bp: 2 },
    });
    assert.deepEqual(coc7.parse(".ra 2b 侦查", ctx), {
      targetAction: "coc7.check",
      structuredInput: { roomCharacterId: "rc-1", skill: "侦查", bp: 2 },
    });
    assert.deepEqual(coc7.parse(".rc p2 侦查 60", ctx), {
      targetAction: "coc7.check",
      structuredInput: { roomCharacterId: "rc-1", skill: "侦查", target: 60, bp: -2 },
    });
    assert.deepEqual(coc7.parse(".rc 2p 侦查", ctx), {
      targetAction: "coc7.check",
      structuredInput: { roomCharacterId: "rc-1", skill: "侦查", bp: -2 },
    });
    assert.deepEqual(coc7.parse(".ra b 侦查", ctx), {
      targetAction: "coc7.check",
      structuredInput: { roomCharacterId: "rc-1", skill: "侦查", bp: 1 },
    });
    assert.deepEqual(coc7.parse(".ra p 侦查", ctx), {
      targetAction: "coc7.check",
      structuredInput: { roomCharacterId: "rc-1", skill: "侦查", bp: -1 },
    });
    assert.deepEqual(coc7.parse(".ra2b 侦查+10", ctx), {
      targetAction: "coc7.check",
      structuredInput: { roomCharacterId: "rc-1", skill: "侦查", bonus: 10, bp: 2 },
    });
  });

  it("accumulates repeated attribute modifications in .st in sequential order", () => {
    const ctx = { roomCharacterId: "rc-1" };

    assert.deepEqual(coc7.parse(".st hp-2 hp-1", ctx), {
      targetAction: "coc7.st",
      structuredInput: {
        roomCharacterId: "rc-1",
        changes: { hp: { op: "add", value: -3 } },
      },
    });

    assert.deepEqual(coc7.parse(".st hp-2 体力-1", ctx), {
      targetAction: "coc7.st",
      structuredInput: {
        roomCharacterId: "rc-1",
        changes: { hp: { op: "add", value: -3 } },
      },
    });

    assert.deepEqual(coc7.parse(".st hp10 hp-2", ctx), {
      targetAction: "coc7.st",
      structuredInput: {
        roomCharacterId: "rc-1",
        changes: { hp: { op: "set", value: 8 } },
      },
    });

    assert.deepEqual(coc7.parse(".st hp-2 hp10", ctx), {
      targetAction: "coc7.st",
      structuredInput: {
        roomCharacterId: "rc-1",
        changes: { hp: { op: "set", value: 10 } },
      },
    });
  });

  it("maps common firearm aliases (手枪/步枪/霰弹枪) in .st, .st show, and .ra", () => {
    const ctx = { roomCharacterId: "rc-1" };

    assert.equal(coc7.ABILITY_ALIASES["手枪"], "射击(手枪)");
    assert.equal(coc7.ABILITY_ALIASES["步枪"], "射击(步枪/霰弹枪)");
    assert.equal(coc7.ABILITY_ALIASES["霰弹枪"], "射击(步枪/霰弹枪)");

    const parsedSet = coc7.parse(".st 手枪60 步枪55 霰弹枪+5", ctx);
    assert.deepEqual(parsedSet, {
      targetAction: "coc7.st",
      structuredInput: {
        roomCharacterId: "rc-1",
        changes: {
          "射击(手枪)": { op: "set", value: 60 },
          "射击(步枪/霰弹枪)": { op: "set", value: 60 },
        },
      },
    });

    const mock = makeMockCpi({ rolls: [30, 50] });
    coc7.st(parsedSet.structuredInput, mock.cpi);
    assert.equal(mock.getStoredData().skills["射击(手枪)"], 60);
    assert.equal(mock.getStoredData().skills["射击(步枪/霰弹枪)"], 60);

    const shownPistol = coc7.stShow({ roomCharacterId: "rc-1", field: "手枪" }, mock.cpi);
    assert.deepEqual(shownPistol, { field: "射击(手枪)", value: 60 });

    const shownShotgun = coc7.stShow({ roomCharacterId: "rc-1", field: "霰弹枪" }, mock.cpi);
    assert.deepEqual(shownShotgun, { field: "射击(步枪/霰弹枪)", value: 60 });

    const checkedPistol = coc7.check({ roomCharacterId: "rc-1", skill: "手枪" }, mock.cpi);
    assert.equal(checkedPistol.skill, "射击(手枪)");
    assert.equal(checkedPistol.target, 60);
    assert.equal(checkedPistol.success, true);

    const checkedRifle = coc7.check({ roomCharacterId: "rc-1", skill: "步枪" }, mock.cpi);
    assert.equal(checkedRifle.skill, "射击(步枪/霰弹枪)");
    assert.equal(checkedRifle.target, 60);
    assert.equal(checkedRifle.success, true);
  });

  it("parses .ti, .li, .en, and .st show commands", () => {
    const ctx = { roomCharacterId: "rc-1" };

    assert.deepEqual(coc7.parse(".ti"), {
      targetAction: "coc7.madness",
      structuredInput: { kind: "temporary" },
    });
    assert.deepEqual(coc7.parse("。LI"), {
      targetAction: "coc7.madness",
      structuredInput: { kind: "summary" },
    });
    assert.equal(coc7.parse(".title"), null);
    assert.equal(coc7.parse(".list"), null);

    assert.deepEqual(coc7.parse(".en 侦查", ctx), {
      targetAction: "coc7.growth",
      structuredInput: { roomCharacterId: "rc-1", skill: "侦查" },
    });
    assert.deepEqual(coc7.parse(".en 侦查 65"), {
      targetAction: "coc7.growth",
      structuredInput: { skill: "侦查", target: 65 },
    });
    assert.deepEqual(coc7.parse(".en侦查70", ctx), {
      targetAction: "coc7.growth",
      structuredInput: { roomCharacterId: "rc-1", skill: "侦查", target: 70 },
    });
    assert.throws(() => coc7.parse(".en", ctx), /格式示例/);
    assert.throws(() => coc7.parse(".en 侦查"), /指定当前技能值/);
    assert.equal(coc7.parse(".english"), null);

    assert.deepEqual(coc7.parse(".st show", ctx), {
      targetAction: "coc7.stShow",
      structuredInput: { roomCharacterId: "rc-1" },
    });
    assert.deepEqual(coc7.parse(".st show 侦查", ctx), {
      targetAction: "coc7.stShow",
      structuredInput: { roomCharacterId: "rc-1", field: "侦查" },
    });
    assert.throws(() => coc7.parse(".st show"), /调查员发言身份/);
  });

  it("supports @character proxy rolling via mentionedRoomCharacterIds[0] with fallback to roomCharacterId", () => {
    const proxyCtx = { roomCharacterId: "rc-self", mentionedRoomCharacterIds: ["rc-npc", "rc-other"] };
    assert.deepEqual(coc7.parse(".ra 侦查", proxyCtx), {
      targetAction: "coc7.check",
      structuredInput: { roomCharacterId: "rc-npc", skill: "侦查" },
    });
    assert.deepEqual(coc7.parse(".rc 力量", proxyCtx), {
      targetAction: "coc7.check",
      structuredInput: { roomCharacterId: "rc-npc", skill: "力量" },
    });
    assert.deepEqual(coc7.parse(".rch b 侦查", proxyCtx), {
      targetAction: "coc7.check",
      structuredInput: { roomCharacterId: "rc-npc", skill: "侦查", bp: 1 },
      narrowAudience: "self_and_kp",
    });
    assert.deepEqual(coc7.parse(".sc 0/1d6", proxyCtx), {
      targetAction: "coc7.sanCheck",
      structuredInput: { roomCharacterId: "rc-npc", successLoss: "0", failLoss: "1d6" },
    });
    assert.deepEqual(coc7.parse(".en 侦查", proxyCtx), {
      targetAction: "coc7.growth",
      structuredInput: { roomCharacterId: "rc-npc", skill: "侦查" },
    });
    assert.deepEqual(coc7.parse(".st hp-2", proxyCtx), {
      targetAction: "coc7.st",
      structuredInput: { roomCharacterId: "rc-npc", changes: { hp: { op: "add", value: -2 } } },
    });
    assert.deepEqual(coc7.parse(".st show 侦查", proxyCtx), {
      targetAction: "coc7.stShow",
      structuredInput: { roomCharacterId: "rc-npc", field: "侦查" },
    });

    // KP without own character can proxy-roll via mention alone
    const kpProxyCtx = { mentionedRoomCharacterIds: ["rc-npc"] };
    assert.deepEqual(coc7.parse(".ra 侦查", kpProxyCtx), {
      targetAction: "coc7.check",
      structuredInput: { roomCharacterId: "rc-npc", skill: "侦查" },
    });

    // Empty mention list falls back to sender's roomCharacterId
    const fallbackCtx = { roomCharacterId: "rc-self", mentionedRoomCharacterIds: [] };
    assert.deepEqual(coc7.parse(".ra 侦查", fallbackCtx), {
      targetAction: "coc7.check",
      structuredInput: { roomCharacterId: "rc-self", skill: "侦查" },
    });
  });
});

describe("coc7.ts - madness (.ti / .li), growth (.en), and stShow (.st show)", () => {
  it("draws deterministic CoC 7th temporary (.ti) and summary (.li) madness symptoms", () => {
    assert.equal(coc7.TEMPORARY_MADNESS_TABLE.length, 10);
    assert.equal(coc7.SUMMARY_MADNESS_TABLE.length, 10);
    assert.match(coc7.describeMadness({ kind: "temporary" }), /临时\/即时疯狂/);
    assert.match(coc7.describeMadness({ kind: "summary" }), /总结疯狂/);

    const tiMock = makeMockCpi({ rolls: [4, 7] });
    const tiRes = coc7.madness({ kind: "temporary" }, tiMock.cpi);
    assert.equal(tiRes.kind, "temporary");
    assert.equal(tiRes.roll, 4);
    assert.equal(tiRes.name, "偏执");
    assert.equal(tiRes.duration, 7);
    assert.equal(tiRes.unit, "轮");
    assert.match(tiMock.replies[0], /即时疯狂症状.*1D10=4【偏执】.*持续 1D10=7 轮/);

    const liMock = makeMockCpi({ rolls: [7, 3] });
    const liRes = coc7.madness({ kind: "summary" }, liMock.cpi);
    assert.equal(liRes.kind, "summary");
    assert.equal(liRes.roll, 7);
    assert.equal(liRes.name, "被收容");
    assert.equal(liRes.duration, 3);
    assert.equal(liRes.unit, "小时");
    assert.match(liMock.replies[0], /总结疯狂症状.*1D10=7【被收容】.*略过 1D10=3 小时/);
  });

  it("handles .en growth success, >95 rule, cap at 99, failure, and secret mode without writing", () => {
    assert.match(coc7.describeGrowth({ skill: "侦查" }), /侦查.*幕间成长/);

    // Growth success (roll 75 > skill 70) -> gain 6 -> 76, persisted with CAS revision
    const okMock = makeMockCpi({ revision: "4", rolls: [75, 6] });
    const okRes = coc7.growth({ roomCharacterId: "rc-1", expectedRevision: "4", skill: "侦查" }, okMock.cpi);
    assert.equal(okRes.success, true);
    assert.equal(okRes.roll, 75);
    assert.equal(okRes.gain, 6);
    assert.equal(okRes.nextValue, 76);
    assert.equal(okRes.persisted, true);
    assert.equal(okMock.writes.length, 1);
    assert.equal(okMock.writes[0].expectedRevision, "4");
    assert.equal(okMock.getStoredData().skills["侦查"], 76);
    assert.match(okMock.replies[0], /成长成功.*70 → 76/);

    // Growth success via >95 rule and capped at 99 (skill 96, roll 96 > 95, gain 8 -> 99)
    const capMock = makeMockCpi({
      revision: "2",
      data: makeFullCard({ skills: { 侦查: 96 } }),
      rolls: [96, 8],
    });
    const capRes = coc7.growth({ roomCharacterId: "rc-1", skill: "侦查" }, capMock.cpi);
    assert.equal(capRes.success, true);
    assert.equal(capRes.nextValue, 99);
    assert.equal(capRes.persisted, true);
    assert.equal(capMock.writes[0].expectedRevision, "2");
    assert.equal(capMock.getStoredData().skills["侦查"], 99);
    assert.match(capMock.replies[0], /上限 99/);

    // Growth failure (roll 70 <= 70 and <= 95) -> does not write
    const failMock = makeMockCpi({ rolls: [70, 9] });
    const failRes = coc7.growth({ roomCharacterId: "rc-1", skill: "侦查" }, failMock.cpi);
    assert.equal(failRes.success, false);
    assert.equal(failRes.gain, 0);
    assert.equal(failRes.nextValue, 70);
    assert.equal(failRes.persisted, false);
    assert.equal(failMock.writes.length, 0);
    assert.match(failMock.replies[0], /成长失败.*保持 70/);

    // Secret mode: canWriteShared() === false -> succeeds without mutating shared card
    const secretMock = makeMockCpi({ canWriteShared: false, rolls: [88, 5] });
    const secretRes = coc7.growth({ roomCharacterId: "rc-1", skill: "侦查" }, secretMock.cpi);
    assert.equal(secretRes.success, true);
    assert.equal(secretRes.nextValue, 75);
    assert.equal(secretRes.persisted, false);
    assert.equal(secretMock.writes.length, 0);
    assert.equal(secretMock.getStoredData().skills["侦查"], 70);
    assert.match(secretMock.replies[0], /秘密帷幕下未自动改写/);

    // Custom target without roomCharacterId
    const customMock = makeMockCpi({ rolls: [80, 4] });
    const customRes = coc7.growth({ skill: "聆听", target: 50 }, customMock.cpi);
    assert.equal(customRes.success, true);
    assert.equal(customRes.nextValue, 54);
    assert.equal(customRes.persisted, false);
    assert.equal(customMock.writes.length, 0);
  });

  it("displays full summary and single field via .st show (including under secret mode)", () => {
    assert.match(coc7.describeStShow({ roomCharacterId: "rc-1" }), /属性摘要/);
    assert.match(coc7.describeStShow({ roomCharacterId: "rc-1", field: "侦查" }), /侦查/);

    const mock = makeMockCpi({ canWriteShared: false });
    const summary = coc7.stShow({ roomCharacterId: "rc-1" }, mock.cpi);
    assert.equal(summary.derived.db, "+1d4");
    assert.equal(summary.derived.build, 1);
    assert.match(mock.replies[0], /HP 12\/12/);
    assert.match(mock.replies[0], /MP 13\/13/);
    assert.match(mock.replies[0], /SAN 65\/99/);
    assert.match(mock.replies[0], /力量60/);
    assert.match(mock.replies[0], /DB \+1d4 · 体格 1/);
    assert.match(mock.replies[0], /侦查70/);

    const oneSkill = coc7.stShow({ roomCharacterId: "rc-1", field: "侦查" }, mock.cpi);
    assert.deepEqual(oneSkill, { field: "侦查", value: 70 });
    assert.match(mock.replies[1], /侦查：70（困难 35 \/ 极难 14）/);

    const hpField = coc7.stShow({ roomCharacterId: "rc-1", field: "hp" }, mock.cpi);
    assert.deepEqual(hpField, { field: "HP", value: 12 });
    assert.match(mock.replies[2], /HP：12 \/ 12/);

    const dbField = coc7.stShow({ roomCharacterId: "rc-1", field: "db" }, mock.cpi);
    assert.deepEqual(dbField, { field: "DB", value: "+1d4" });

    assert.throws(() => coc7.stShow({ roomCharacterId: "rc-1", field: "不存在的技能" }, mock.cpi), /未找到/);
  });
});

describe("coc7.ts - st clamping, validation & revision passthrough", () => {
  it("applies maxHp/maxMp/maxSan before hp/mp/san regardless of key order", () => {
    const mock1 = makeMockCpi({ data: makeFullCard({ status: { hp: 10, maxHp: 10, mp: 10, maxMp: 10, san: 50, maxSan: 50 } }) });
    const parsed1 = coc7.parse(".st hp15 maxhp15", { roomCharacterId: "rc-1" });
    coc7.st(parsed1.structuredInput, mock1.cpi);
    assert.equal(mock1.getStoredData().status.maxHp, 15);
    assert.equal(mock1.getStoredData().status.hp, 15);

    const mock2 = makeMockCpi({ data: makeFullCard({ status: { hp: 10, maxHp: 10, mp: 10, maxMp: 10, san: 50, maxSan: 50 } }) });
    const parsed2 = coc7.parse(".st maxhp15 hp15", { roomCharacterId: "rc-1" });
    coc7.st(parsed2.structuredInput, mock2.cpi);
    assert.equal(mock2.getStoredData().status.maxHp, 15);
    assert.equal(mock2.getStoredData().status.hp, 15);
  });

  it("clamps current hp/mp/san down when maxHp/maxMp/maxSan is lowered", () => {
    const mock = makeMockCpi({
      data: makeFullCard({ status: { hp: 14, maxHp: 14, mp: 12, maxMp: 12, san: 70, maxSan: 80 } }),
    });
    coc7.st(
      {
        roomCharacterId: "rc-1",
        changes: {
          maxHp: { op: "set", value: 9 },
          maxMp: { op: "add", value: -4 },
          maxSan: { op: "set", value: 60 },
        },
      },
      mock.cpi,
    );
    assert.deepEqual(mock.getStoredData().status, {
      hp: 9,
      maxHp: 9,
      mp: 8,
      maxMp: 8,
      san: 60,
      maxSan: 60,
    });
  });

  it("enforces <= 32 entries and validate(nextData) before writeCharacter in st", () => {
    const mock = makeMockCpi();
    const changes33 = {};
    for (let i = 0; i < 33; i++) {
      changes33[`技能_${i}`] = { op: "set", value: 50 };
    }
    assert.throws(() => coc7.st({ roomCharacterId: "rc-1", changes: changes33 }, mock.cpi), /32/);

    const skills128 = {};
    for (let i = 0; i < 128; i++) {
      skills128[`已有技能_${i}`] = 40;
    }
    const mockFullSkills = makeMockCpi({ data: makeFullCard({ skills: skills128 }) });
    assert.throws(
      () => coc7.st({ roomCharacterId: "rc-1", changes: { 新增第129项技能: { op: "set", value: 50 } } }, mockFullSkills.cpi),
      /超出合法边界/,
    );
    assert.equal(mockFullSkills.writes.length, 0);
  });

  it("does not check expectedRevision in read-only check, and passes expectedRevision to writeCharacter in sanCheck/st", () => {
    const mockCheck = makeMockCpi({ revision: "5", rolls: [35] });
    const chkRes = coc7.check(
      {
        roomCharacterId: "rc-1",
        expectedRevision: "1", // stale revision must NOT fail read-only check
        skill: "侦查",
      },
      mockCheck.cpi,
    );
    assert.equal(chkRes.roll, 35);
    assert.equal(chkRes.success, true);

    const mockSc = makeMockCpi({ revision: "5", rolls: [80, 4] });
    coc7.sanCheck(
      {
        roomCharacterId: "rc-1",
        expectedRevision: "2",
        successLoss: "0",
        failLoss: "1d6",
      },
      mockSc.cpi,
    );
    assert.equal(mockSc.writes.length, 1);
    assert.equal(mockSc.writes[0].expectedRevision, "2");

    const mockSt = makeMockCpi({ revision: "5" });
    coc7.st(
      {
        roomCharacterId: "rc-1",
        expectedRevision: "3",
        changes: { hp: { op: "add", value: -2 } },
      },
      mockSt.cpi,
    );
    assert.equal(mockSt.writes.length, 1);
    assert.equal(mockSt.writes[0].expectedRevision, "3");

    // Defaults to card.revision when expectedRevision is omitted
    const mockStDefault = makeMockCpi({ revision: "7" });
    coc7.st(
      {
        roomCharacterId: "rc-1",
        changes: { hp: { op: "add", value: -1 } },
      },
      mockStDefault.cpi,
    );
    assert.equal(mockStDefault.writes[0].expectedRevision, "7");
  });
});

describe("build artifact, manifest & window contract sanity", () => {
  it("verifies manifest.json actions, copywritingKeys, and complete commands metadata", () => {
    const manifest = JSON.parse(readFileSync(path.join(rootDir, "manifest.json"), "utf8"));
    assert.match(manifest.implementationVersion, /^\d+\.\d+\.\d+$/);
    assert.equal(manifest.capabilities.includes("roomState.read"), true);
    assert.equal(manifest.capabilities.includes("roomState.write"), true);
    assert.equal(manifest.capabilities.includes("spaceState.read"), true);
    assert.equal(manifest.capabilities.includes("spaceState.write"), true);
    const actionNames = new Set(manifest.actions.map((a) => a.name));
    for (const expectedAction of [
      "coc7.roll",
      "coc7.check",
      "coc7.sanCheck",
      "coc7.st",
      "coc7.stShow",
      "coc7.growth",
      "coc7.madness",
      "coc7.setCocRule",
    ]) {
      assert.equal(actionNames.has(expectedAction), true, `missing action ${expectedAction}`);
    }
    assert.equal(actionNames.has("coc7.configureDiceMaid"), false);

    const queryNames = new Set(manifest.queries.map((q) => q.name));
    assert.equal(queryNames.has("coc7.character"), true);
    assert.equal(queryNames.has("coc7.getDiceMaid"), false);

    assert.equal(Array.isArray(manifest.copywritingKeys), true);
    const cwKeys = new Set(manifest.copywritingKeys.map((k) => k.key));
    for (const expectedKey of [
      "大成功",
      "极难成功",
      "困难成功",
      "常规成功",
      "失败",
      "大失败",
      "理智检定_大成功",
      "理智检定_成功",
      "理智检定_失败",
      "理智检定_大失败",
      "疯狂_临时",
      "疯狂_总结",
      "成长_成功",
      "成长_失败",
      "掷骰",
    ]) {
      assert.equal(cwKeys.has(expectedKey), true, `missing copywritingKey ${expectedKey}`);
    }

    assert.equal(Array.isArray(manifest.commands), true);
    const coveredTokens = new Set();
    for (const cmd of manifest.commands) {
      assert.equal(typeof cmd.name, "string");
      assert.equal(typeof cmd.summary, "string");
      assert.equal(typeof cmd.usage, "string");
      assert.equal(Array.isArray(cmd.examples) && cmd.examples.length > 0, true);
      assert.equal(actionNames.has(cmd.action), true, `command ${cmd.name} references unknown action ${cmd.action}`);
      coveredTokens.add(cmd.name);
      if (Array.isArray(cmd.aliases)) {
        for (const alias of cmd.aliases) coveredTokens.add(alias);
      }
    }
    for (const expectedCmd of [".r", ".rd", ".rh", ".ra", ".rc", ".rah", ".rch", ".sc", ".st", ".st show", ".en", ".ti", ".li", ".setcoc"]) {
      assert.equal(coveredTokens.has(expectedCmd), true, `missing command metadata for ${expectedCmd}`);
    }
  });

  it("verifies window files support 4-tier audience, madness shortcuts, skill growth, and keep bridge invariants", () => {
    const manifest = JSON.parse(readFileSync(path.join(rootDir, "manifest.json"), "utf8"));
    const sheetWin = manifest.windows.find((w) => w.windowId === "sheet");
    const editorWin = manifest.windows.find((w) => w.windowId === "character-editor");
    assert.deepEqual(sheetWin, {
      windowId: "sheet",
      entry: "window/sheet.js",
      mode: "doormaker",
      slot: "room",
      title: "调查员角色卡",
    });
    assert.deepEqual(editorWin, {
      windowId: "character-editor",
      entry: "window/character-editor.js",
      mode: "doormaker",
      slot: "characterEditor",
      title: "调查员角色卡编辑",
    });

    const sheetSrc = readFileSync(path.join(rootDir, "window-src/SheetApp.tsx"), "utf8");
    assert.equal(sheetSrc.includes("retryBtn"), false);
    assert.equal(sheetSrc.includes("submitting"), true);
    assert.equal(sheetSrc.includes("revision_conflict"), true);
    assert.equal(sheetSrc.includes("focusCharacter"), true);
    assert.equal(sheetSrc.includes("focusCharacterId"), true);
    assert.match(sheetSrc, /bridge\.call\('close'\)\.catch/);

    // 4-tier audience selector + member picker
    assert.equal(sheetSrc.includes("value: 'room'"), true);
    assert.equal(sheetSrc.includes("value: 'self_and_kp'"), true);
    assert.equal(sheetSrc.includes("value: 'kp'"), true);
    assert.equal(sheetSrc.includes("value: 'members'"), true);
    assert.equal(sheetSrc.includes("viewerUserId"), true);
    assert.equal(sheetSrc.includes("view.members"), true);

    // Madness shortcuts & skill growth button
    assert.equal(sheetSrc.includes("triggerMadness('temporary')"), true);
    assert.equal(sheetSrc.includes("triggerMadness('summary')"), true);
    assert.equal(sheetSrc.includes("coc7.madness"), true);
    assert.equal(sheetSrc.includes("coc7.growth"), true);
    assert.equal(sheetSrc.includes('label=".en"'), true);
  });

  it("verifies dist/plugin.js IIFE global plugin contract and clean dist/ when built", () => {
    const distPlugin = path.join(rootDir, "dist/plugin.js");
    if (!existsSync(distPlugin)) return;

    assert.equal(existsSync(path.join(rootDir, "dist/dice.js")), false);
    const code = readFileSync(distPlugin, "utf8");
    const sandbox = {};
    vm.runInNewContext(code, sandbox);
    assert.equal(typeof sandbox.plugin, "object");
    for (const fn of [
      "validate",
      "parse",
      "character",
      "describeRoll",
      "roll",
      "describeCheck",
      "check",
      "describeSanCheck",
      "sanCheck",
      "describeSt",
      "st",
      "describeStShow",
      "stShow",
      "describeGrowth",
      "growth",
      "describeMadness",
      "madness",
      "describeSetCocRule",
      "setCocRule",
    ]) {
      assert.equal(typeof sandbox.plugin[fn], "function", `missing export ${fn}`);
    }
    assert.equal(sandbox.plugin.validate({}), true);
    assert.deepEqual(JSON.parse(JSON.stringify(sandbox.plugin.parse(".rh 1d100"))), {
      targetAction: "coc7.roll",
      structuredInput: { expr: "1d100" },
      narrowAudience: "self_and_kp",
    });
  });
});

describe("coc7.ts - Dice Maid copywriting cards, weighted lines, #tag# extraction & space .setcoc", () => {
  function makeSpaceAndBotCpi({
    revision = "1",
    data = makeFullCard(),
    rolls = [],
    canWriteShared = true,
    spaceState = null,
    spaceStateRev = "0",
    botCard = null,
  } = {}) {
    let rollIdx = 0;
    const writes = [];
    const spaceStateWrites = [];
    const rollCalls = [];
    const replies = [];
    let storedData = data;
    let storedSpaceState = spaceState;
    let storedSpaceRev = spaceStateRev;

    return {
      writes,
      spaceStateWrites,
      rollCalls,
      replies,
      getStoredSpaceState: () => storedSpaceState,
      cpi: {
        canWriteShared: () => canWriteShared,
        readCharacter: (roomCharacterId) => ({
          roomCharacterId,
          revision,
          data: storedData,
        }),
        writeCharacter: (roomCharacterId, expectedRevision, nextData) => {
          writes.push({ roomCharacterId, expectedRevision, data: nextData });
          storedData = nextData;
          return true;
        },
        readBotCard: () => botCard,
        readSpaceState: (key) => ({
          key,
          revision: storedSpaceRev,
          data: storedSpaceState,
        }),
        writeSpaceState: (key, nextData, expectedRevision) => {
          spaceStateWrites.push({ key, data: nextData, expectedRevision });
          storedSpaceState = nextData;
          storedSpaceRev = String(parseInt(storedSpaceRev, 10) + 1);
          return { key, revision: storedSpaceRev, data: storedSpaceState };
        },
        roll: (sides) => {
          rollCalls.push(sides);
          if (rollIdx < rolls.length) {
            const val = rolls[rollIdx++];
            return typeof val === "function" ? val(sides) : val;
          }
          return Math.min(sides, 1);
        },
        reply: (text, avatarLabel) => {
          replies.push({ text, avatarLabel });
          return true;
        },
      },
    };
  }

  it("validates valid and invalid CoC7 dicemaid copywriting cards alongside investigator cards", () => {
    assert.equal(coc7.validate({ copywriting: {} }), true);
    assert.equal(
      coc7.validate({
        description: "冷淡系月无骰娘",
        copywriting: {
          大成功: ["::3::不错嘛。#高兴#", "::1::居然成了？#默认#"],
          大失败: ["哈哈哈哈！#嘲笑#"],
        },
      }),
      true,
    );
    // Reject extra unknown top-level field
    assert.equal(coc7.validate({ copywriting: {}, extra: 1 }), false);
    // Reject non-array value
    assert.equal(coc7.validate({ copywriting: { 大成功: "not-array" } }), false);
    // Reject empty line or >500 chars
    assert.equal(coc7.validate({ copywriting: { 大成功: [""] } }), false);
    assert.equal(coc7.validate({ copywriting: { 大成功: ["a".repeat(501)] } }), false);
    // Reject >32 lines per key
    assert.equal(coc7.validate({ copywriting: { 大成功: Array.from({ length: 33 }, () => "x") } }), false);
    // Reject >64 keys
    const tooManyKeys = {};
    for (let i = 0; i < 65; i++) tooManyKeys[`k_${i}`] = ["hi"];
    assert.equal(coc7.validate({ copywriting: tooManyKeys }), false);
    // Reject >500 description
    assert.equal(coc7.validate({ copywriting: {}, description: "d".repeat(501) }), false);
    assert.equal(coc7.validate({ copywriting: {}, description: 123 }), false);
  });

  it("parses ::weight:: prefixes and extracts/strips the last #tag#", () => {
    assert.deepEqual(coc7.parseWeightedLine("普通台词"), { weight: 1, text: "普通台词" });
    assert.deepEqual(coc7.parseWeightedLine("::5::高权重台词#高兴#"), { weight: 5, text: "高权重台词#高兴#" });
    assert.deepEqual(coc7.parseWeightedLine("::0::零权重回退为1"), { weight: 1, text: "零权重回退为1" });

    assert.deepEqual(coc7.extractLastTagAndStrip("结果行\n先#高兴#再#嘲笑#结束"), {
      text: "结果行\n先再结束",
      tag: "嘲笑",
    });
    assert.deepEqual(coc7.extractLastTagAndStrip("只有结果\n#嘲笑#"), {
      text: "只有结果",
      tag: "嘲笑",
    });
    assert.deepEqual(coc7.extractLastTagAndStrip("没有标签的普通文本"), {
      text: "没有标签的普通文本",
    });
  });

  it("parses .setcoc 0..5 and rejects missing or out-of-range rule numbers", () => {
    assert.deepEqual(coc7.parse(".setcoc 0"), {
      targetAction: "coc7.setCocRule",
      structuredInput: { cocRule: 0 },
    });
    assert.deepEqual(coc7.parse("。setcoc 5"), {
      targetAction: "coc7.setCocRule",
      structuredInput: { cocRule: 5 },
    });
    assert.deepEqual(coc7.parse(".setcoc3"), {
      targetAction: "coc7.setCocRule",
      structuredInput: { cocRule: 3 },
    });
    assert.throws(() => coc7.parse(".setcoc"), /0\.\.5/);
    assert.throws(() => coc7.parse(".setcoc 6"), /0\.\.5/);
    assert.throws(() => coc7.parse(".setcoc abc"), /0\.\.5/);
    assert.equal(coc7.parse(".setcocfoo"), null);
  });

  it("persists space-level house rule via readSpaceState/writeSpaceState and applies it to checks", () => {
    const mock = makeSpaceAndBotCpi({ rolls: [2] });
    assert.match(coc7.describeSetCocRule({ cocRule: 0 }), /空间.*规则 0/);
    const setRes = coc7.setCocRule({ cocRule: 0 }, mock.cpi);
    assert.equal(setRes.cocRule, 0);
    assert.equal(mock.spaceStateWrites.length, 1);
    assert.equal(mock.spaceStateWrites[0].key, "rule");
    assert.equal(mock.spaceStateWrites[0].expectedRevision, "0");
    assert.deepEqual(mock.getStoredSpaceState(), { cocRule: 0 });
    assert.equal(mock.replies[0].avatarLabel, undefined);

    // Card has cocRule=2 (where roll 2 on 70 would be critical),
    // but space setCocRule=0 makes roll 2 an extreme success instead!
    const chk = coc7.check({ roomCharacterId: "rc-1", skill: "侦查" }, mock.cpi);
    assert.equal(chk.level, "extreme");
    assert.equal(mock.replies[1].avatarLabel, "成功");

    // Secret mode cannot mutate space house rule
    const secretMock = makeSpaceAndBotCpi({ canWriteShared: false });
    assert.throws(() => coc7.setCocRule({ cocRule: 1 }, secretMock.cpi), /秘密受众/);
  });

  it("appends weighted flavor copywriting after intact neutral rule facts and lets #tag# override mood", () => {
    const botCard = {
      characterId: "dm-card-1",
      revision: "1",
      data: {
        copywriting: {
          大成功: ["::1::少见的夸奖#高兴#", "::3::天命所归啊！#得意#"],
          大失败: ["哈哈，惨烈翻车~#嘲笑#"],
          掷骰: ["::2::月色下的骰子落定了。#默认#", "::1::听见回响了吗？#高兴#"],
          理智检定_失败: ["理智碎了一地哦~#嘲笑#"],
          疯狂_临时: ["陷入疯狂的边缘啦。#嘲笑#"],
          成长_成功: ["学得挺快嘛！#高兴#"],
        },
      },
    };

    // 1. Check critical: d100=1, weighted draw on totalWeight=4 => draw=2 selects "::3::天命所归啊！#得意#"
    const m1 = makeSpaceAndBotCpi({ botCard, rolls: [1, 2] });
    coc7.check({ roomCharacterId: "rc-1", skill: "侦查" }, m1.cpi);
    assert.deepEqual(m1.rollCalls, [100, 4]);
    assert.equal(m1.replies[0].text, "🎯 「侦查」检定：D100=1 / 70 → 【大成功】\n天命所归啊！");
    assert.equal(m1.replies[0].avatarLabel, "得意");

    // 2. Check critical with draw=1 selects first line "::1::少见的夸奖#高兴#"
    const m2 = makeSpaceAndBotCpi({ botCard, rolls: [1, 1] });
    coc7.check({ roomCharacterId: "rc-1", skill: "侦查" }, m2.cpi);
    assert.equal(m2.replies[0].text, "🎯 「侦查」检定：D100=1 / 70 → 【大成功】\n少见的夸奖");
    assert.equal(m2.replies[0].avatarLabel, "高兴");

    // 3. Check fumble (single line -> no extra roll call)
    const m3 = makeSpaceAndBotCpi({ botCard, rolls: [100] });
    coc7.check({ roomCharacterId: "rc-1", skill: "侦查" }, m3.cpi);
    assert.deepEqual(m3.rollCalls, [100]);
    assert.equal(m3.replies[0].text, "🎯 「侦查」检定：D100=100 / 70 → 【大失败】\n哈哈，惨烈翻车~");
    assert.equal(m3.replies[0].avatarLabel, "嘲笑");

    // 4. Public roll (.r) appends flavor + strips #tag#
    const m4 = makeSpaceAndBotCpi({ botCard, rolls: [42, 3] });
    coc7.roll({ expr: "1d100", reason: "观察" }, m4.cpi);
    assert.deepEqual(m4.rollCalls, [100, 3]);
    assert.equal(m4.replies[0].text, "🎲 掷骰 [观察]：1d100 = 42\n听见回响了吗？");
    assert.equal(m4.replies[0].avatarLabel, "高兴");

    // 5. SanCheck failure appends 理智检定_失败 and overrides fallback mood with #嘲笑#
    const m5 = makeSpaceAndBotCpi({ botCard, rolls: [80, 6] });
    coc7.sanCheck({ roomCharacterId: "rc-1", successLoss: "0", failLoss: "1d6" }, m5.cpi);
    assert.match(m5.replies[0].text, /^🧠 理智检定（0\/1d6）：D100=80\/65 【失败】，理智损失 6 点 · SAN：65 → 59.*\n理智碎了一地哦~$/);
    assert.equal(m5.replies[0].avatarLabel, "嘲笑");

    // 6. Madness (.ti) & Growth (.en) append flavor while keeping neutral facts intact
    const m6 = makeSpaceAndBotCpi({ botCard, rolls: [4, 7] });
    coc7.madness({ kind: "temporary" }, m6.cpi);
    assert.match(m6.replies[0].text, /^🌀 即时疯狂症状（\.ti）：1D10=4【偏执】 · 持续 1D10=7 轮\n.*\n陷入疯狂的边缘啦。$/);
    assert.equal(m6.replies[0].avatarLabel, "嘲笑");

    const m7 = makeSpaceAndBotCpi({ botCard, rolls: [90, 5] });
    coc7.growth({ roomCharacterId: "rc-1", skill: "侦查" }, m7.cpi);
    assert.match(m7.replies[0].text, /^📈 「侦查」幕间成长检定：D100=90 \/ 70 → 【成长成功】，成长 1D10=5 · 侦查：70 → 75\n学得挺快嘛！$/);
    assert.equal(m7.replies[0].avatarLabel, "高兴");
  });

  it("does NOT append flavor copywriting on dark rolls (.rh/.rch), .st, .st show, or .setcoc", () => {
    const botCard = {
      characterId: "dm-card-1",
      revision: "1",
      data: {
        copywriting: {
          掷骰: ["吵闹的普通掷骰台词#高兴#"],
          大成功: ["吵闹的大成功台词#高兴#"],
        },
      },
    };

    // Dark roll (.rh -> canWriteShared=false)
    const darkRoll = makeSpaceAndBotCpi({ botCard, canWriteShared: false, rolls: [55] });
    coc7.roll({ expr: "1d100", reason: "暗中观察" }, darkRoll.cpi);
    assert.deepEqual(darkRoll.rollCalls, [100]);
    assert.equal(darkRoll.replies[0].text, "🎲 掷骰 [暗中观察]：1d100 = 55");
    assert.equal(darkRoll.replies[0].text.includes("吵闹"), false);

    // Dark check (.rch -> canWriteShared=false)
    const darkCheck = makeSpaceAndBotCpi({ botCard, canWriteShared: false, rolls: [1] });
    coc7.check({ roomCharacterId: "rc-1", skill: "侦查" }, darkCheck.cpi);
    assert.deepEqual(darkCheck.rollCalls, [100]);
    assert.equal(darkCheck.replies[0].text, "🎯 「侦查」检定：D100=1 / 70 → 【大成功】");
    assert.equal(darkCheck.replies[0].text.includes("吵闹"), false);

    // .st, .st show, .setcoc remain clean
    const utilMock = makeSpaceAndBotCpi({ botCard });
    coc7.st({ roomCharacterId: "rc-1", changes: { hp: { op: "add", value: -1 } } }, utilMock.cpi);
    coc7.stShow({ roomCharacterId: "rc-1", field: "hp" }, utilMock.cpi);
    coc7.setCocRule({ cocRule: 3 }, utilMock.cpi);
    assert.equal(utilMock.replies[0].text.includes("\n"), false);
    assert.equal(utilMock.replies[1].text.includes("\n"), false);
    assert.equal(utilMock.replies[2].text.includes("\n"), false);
  });
});
