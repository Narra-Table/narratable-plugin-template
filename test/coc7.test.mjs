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
  it("returns null for .rh hidden roll commands so hidden rolls are controlled solely by host audience", () => {
    assert.equal(coc7.parse(".rh"), null);
    assert.equal(coc7.parse(".rh 1d100"), null);
    assert.equal(coc7.parse(".rh1d100"), null);
    assert.equal(coc7.parse(".rh 侦查"), null);
    assert.equal(coc7.parse("。rh 2d6"), null);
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

describe("build artifact & window contract sanity", () => {
  it("verifies window files remove debug retryBtn and handle close error", () => {
    const html = readFileSync(path.join(rootDir, "window/index.html"), "utf8");
    const js = readFileSync(path.join(rootDir, "window/index.js"), "utf8");
    assert.equal(html.includes("retryBtn"), false);
    assert.equal(js.includes("retryBtn"), false);
    assert.equal(js.includes("submitting"), true);
    assert.equal(js.includes("revision_conflict"), true);
    assert.match(js, /call\('close'\)\.catch/);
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
    ]) {
      assert.equal(typeof sandbox.plugin[fn], "function", `missing export ${fn}`);
    }
    assert.equal(sandbox.plugin.validate({}), true);
    assert.equal(sandbox.plugin.parse(".rh 1d100"), null);
  });
});
