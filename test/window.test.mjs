import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const doormakerEntry = path.resolve(rootDir, "../packages/doormaker/src/index.ts");
const doormakerTreeStoreEntry = path.resolve(rootDir, "../packages/doormaker/src/host/treeStore.ts");
const doormakerNodeModules = path.resolve(rootDir, "../packages/doormaker/node_modules");

const MAX_WINDOW_FILE_BYTES = 1 << 20;

async function loadBundledModule(entrySource) {
  const result = await esbuild.build({
    stdin: {
      contents: entrySource,
      resolveDir: rootDir,
      loader: "tsx",
    },
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "es2020",
    jsx: "automatic",
    define: {
      "process.env.NODE_ENV": '"production"',
    },
    alias: {
      doormaker: doormakerEntry,
      "doormaker-treestore": doormakerTreeStoreEntry,
    },
    nodePaths: [doormakerNodeModules],
  });
  const code = result.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
  return import(dataUrl);
}

const coc7Sheet = await loadBundledModule(`export * from "./window-src/coc7Sheet.ts";`);

const runtimeHarness = await loadBundledModule(`
  export * as React from "react";
  export {
    createDoormakerRoot,
    createHostRpcDispatcher,
    createMemoryTransportPair,
  } from "doormaker";
  export { DoormakerTreeStore } from "doormaker-treestore";
  export { SheetApp } from "./window-src/SheetApp.tsx";
  export { CharacterEditorApp } from "./window-src/CharacterEditorApp.tsx";
`);

function collectTreeText(store, nodeId) {
  const node = store.getNode(nodeId);
  if (!node) return "";
  if (node.kind === "text") return node.text;
  if (node.kind === "root") {
    return node.children.map((id) => collectTreeText(store, id)).join("");
  }
  const parts = [];
  if (typeof node.props.label === "string") parts.push(node.props.label);
  if (typeof node.props.title === "string") parts.push(node.props.title);
  if (typeof node.props.meta === "string") parts.push(node.props.meta);
  for (const childId of node.children) {
    parts.push(collectTreeText(store, childId));
  }
  return parts.join(" ");
}

function getAllElementNodes(store) {
  const result = [];
  const visit = (id) => {
    const node = store.getNode(id);
    if (!node) return;
    if (node.kind === "element") {
      result.push(node);
      for (const cid of node.children) visit(cid);
    } else if (node.kind === "root") {
      for (const cid of node.children) visit(cid);
    }
  };
  visit(0);
  return result;
}

function getNodeText(store, node) {
  return collectTreeText(store, node.id).replace(/\s+/g, " ").trim();
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function setupHostApp(Component, rpcHandler, initialOptions) {
  const pair = runtimeHarness.createMemoryTransportPair();
  const store = new runtimeHarness.DoormakerTreeStore();
  let nextEventId = 1;

  const unsubTree = pair.host.subscribe((msg) => {
    store.applyMessage(msg);
  });
  const unsubRpc = runtimeHarness.createHostRpcDispatcher(pair.host, rpcHandler);
  const root = runtimeHarness.createDoormakerRoot(pair.guest, initialOptions);
  root.render(runtimeHarness.React.createElement(Component));

  return {
    pair,
    store,
    root,
    sendInit(initialProps, theme = "light") {
      pair.host.send({ kind: "init", theme, initialProps });
    },
    sendPush(topic, payload) {
      pair.host.send({ kind: "hostPush", topic, payload });
    },
    dispatchEvent(nodeId, eventName, payload) {
      pair.host.send({
        kind: "event",
        eventId: nextEventId++,
        nodeId,
        eventName,
        ...(payload !== undefined ? { payload } : {}),
      });
    },
    cleanup() {
      root.unmount();
      unsubRpc();
      unsubTree();
      pair.host.close();
      pair.guest.close();
    },
  };
}

describe("coc7Sheet - pure data & .st parser/exporter", () => {
  it("parses glued Chinese .st command and derives HP/MP/SAN automatically", () => {
    const res = coc7Sheet.parseCoc7St(
      ".st 力量60体质55体型65敏捷70外貌50智力75意志60教育80幸运50侦查65图书馆70克苏鲁神话10",
    );

    assert.equal(res.matchedStats.length, 9);
    assert.deepEqual(res.data.stats, {
      str: 60,
      con: 55,
      siz: 65,
      dex: 70,
      app: 50,
      int: 75,
      pow: 60,
      edu: 80,
      luck: 50,
    });
    assert.deepEqual(res.data.status, {
      hp: 12,
      maxHp: 12,
      mp: 12,
      maxMp: 12,
      san: 60,
      maxSan: 89,
    });
    assert.deepEqual(res.data.skills, {
      侦查: 65,
      图书馆使用: 70,
      克苏鲁神话: 10,
    });
    assert.equal(coc7Sheet.isValidCoc7Data(res.data), true);
  });

  it("parses fullwidth period 。st with English aliases and mixed Chinese skills", () => {
    const res = coc7Sheet.parseCoc7St("。st str60 dex70 CON50 SIZ60 POW75 侦察65 cm5 电脑40 驾驶35");

    assert.equal(res.data.stats.str, 60);
    assert.equal(res.data.stats.dex, 70);
    assert.equal(res.data.stats.con, 50);
    assert.equal(res.data.stats.siz, 60);
    assert.equal(res.data.stats.pow, 75);
    assert.deepEqual(res.data.status, {
      hp: 11,
      maxHp: 11,
      mp: 15,
      maxMp: 15,
      san: 75,
      maxSan: 94,
    });
    assert.deepEqual(res.data.skills, {
      侦查: 65,
      克苏鲁神话: 5,
      计算机使用: 40,
      汽车驾驶: 35,
    });
    assert.equal(coc7Sheet.isValidCoc7Data(res.data), true);
  });

  it("parses prefix-free text with fullwidth spaces, colons, digits, newlines, and composite skill names", () => {
    const raw = [
      "力量：６０\u3000敏捷：７０",
      "灵感: 80, 知识=75; 运气 55",
      "技艺:摄影 35 格斗(斗殴)50 信用 40 开锁 30 领航 25 重型机械 15",
    ].join("\n");

    const res = coc7Sheet.parseCoc7St(raw);
    assert.equal(res.data.stats.str, 60);
    assert.equal(res.data.stats.dex, 70);
    assert.equal(res.data.stats.int, 80);
    assert.equal(res.data.stats.edu, 75);
    assert.equal(res.data.stats.luck, 55);
    assert.deepEqual(res.data.skills, {
      "技艺:摄影": 35,
      "格斗(斗殴)": 50,
      信用评级: 40,
      锁匠: 30,
      导航: 25,
      操作重型机械: 15,
    });
    assert.equal(coc7Sheet.isValidCoc7Data(res.data), true);
  });

  it("maps firearm aliases (手枪 / 步枪 / 霰弹枪) in .st import", () => {
    const res = coc7Sheet.parseCoc7St(".st 手枪60 步枪55 霰弹枪+5");
    assert.deepEqual(res.data.skills, {
      "射击(手枪)": 60,
      "射击(步枪/霰弹枪)": 60,
    });
    assert.equal(coc7Sheet.isValidCoc7Data(res.data), true);
  });

  it("respects explicit status values, slash shorthand, and ignores derived-only tokens like db+1d4", () => {
    const res = coc7Sheet.parseCoc7St(
      ".st 体质50 体型60 意志70 hp9/12 mp10 san值55 sanm85 db+1d4 体格1 移动8 侦查60",
    );

    assert.deepEqual(res.data.status, {
      hp: 9,
      maxHp: 12,
      mp: 10,
      maxMp: 14,
      san: 55,
      maxSan: 85,
    });
    assert.deepEqual(res.data.skills, { 侦查: 60 });
    assert.deepEqual(res.ignoredTokens, ["db+1d4", "体格1", "移动8"]);
    assert.equal(res.warnings.length > 0, true);
    assert.equal(coc7Sheet.isValidCoc7Data(res.data), true);
  });

  it("clamps derived san to maxSan when pow exceeds 99 - cm", () => {
    const res = coc7Sheet.parseCoc7St(".st 意志85 cm30");
    assert.equal(res.data.status.maxSan, 69);
    assert.equal(res.data.status.san, 69);
  });

  it("preserves unaffected baseData fields on incremental .st import and re-derives when dependencies change", () => {
    const base = coc7Sheet.normalizeCoc7Data({
      basic: { occupation: "记者", era: "1920s" },
      stats: { str: 50, con: 50, siz: 60, dex: 60, app: 50, int: 70, pow: 60, edu: 70, luck: 50 },
      status: { hp: 7, maxHp: 11, mp: 12, maxMp: 12, san: 52, maxSan: 99 },
      skills: { 侦查: 50 },
      cocRule: 1,
    });

    const skillOnly = coc7Sheet.parseCoc7St(".st 图书馆70 潜行45", base);
    assert.deepEqual(skillOnly.data.basic, { occupation: "记者", era: "1920s" });
    assert.equal(skillOnly.data.cocRule, 1);
    assert.equal(skillOnly.data.status.hp, 7);
    assert.deepEqual(skillOnly.data.skills, { 侦查: 50, 图书馆使用: 70, 潜行: 45 });

    const statsUpdated = coc7Sheet.parseCoc7St(".st 体质70 体型70 意志80", base);
    assert.equal(statsUpdated.data.status.maxHp, 14);
    assert.equal(statsUpdated.data.status.hp, 14);
    assert.equal(statsUpdated.data.status.maxMp, 16);
    assert.equal(statsUpdated.data.status.mp, 16);
    assert.equal(statsUpdated.data.status.san, 80);
  });

  it("round-trips JSON <-> sheet <-> .st export text cleanly", () => {
    const original = coc7Sheet.serializeCoc7Data({
      basic: { occupation: "私家侦探", era: "1920s" },
      stats: { str: 65, con: 60, siz: 65, dex: 70, app: 55, int: 75, pow: 65, edu: 70, luck: 50 },
      status: { hp: 10, maxHp: 12, mp: 11, maxMp: 13, san: 58, maxSan: 94 },
      skills: { 侦查: 70, 图书馆使用: 60, 克苏鲁神话: 5 },
      cocRule: 2,
    });

    const stText = coc7Sheet.exportCoc7ToSt(original);
    assert.equal(stText.startsWith(".st "), true);

    const reparsed = coc7Sheet.parseCoc7St(stText);
    assert.deepEqual(reparsed.data.stats, original.stats);
    assert.deepEqual(reparsed.data.status, original.status);
    assert.deepEqual(reparsed.data.skills, original.skills);
    assert.equal(coc7Sheet.isValidCoc7Data(reparsed.data), true);
  });

  it("computes DB and Build matching plugin/src/coc7.ts thresholds", () => {
    const base = coc7Sheet.createDefaultCoc7Data().stats;
    assert.deepEqual(
      {
        db: coc7Sheet.computeCoc7Derived({ ...base, str: 30, siz: 30 }).db,
        build: coc7Sheet.computeCoc7Derived({ ...base, str: 30, siz: 30 }).build,
      },
      { db: "-2", build: -2 },
    );
    assert.deepEqual(
      {
        db: coc7Sheet.computeCoc7Derived({ ...base, str: 40, siz: 40 }).db,
        build: coc7Sheet.computeCoc7Derived({ ...base, str: 40, siz: 40 }).build,
      },
      { db: "-1", build: -1 },
    );
    assert.deepEqual(
      {
        db: coc7Sheet.computeCoc7Derived({ ...base, str: 60, siz: 60 }).db,
        build: coc7Sheet.computeCoc7Derived({ ...base, str: 60, siz: 60 }).build,
      },
      { db: "0", build: 0 },
    );
    assert.deepEqual(
      {
        db: coc7Sheet.computeCoc7Derived({ ...base, str: 80, siz: 80 }).db,
        build: coc7Sheet.computeCoc7Derived({ ...base, str: 80, siz: 80 }).build,
      },
      { db: "+1d4", build: 1 },
    );
    assert.deepEqual(
      {
        db: coc7Sheet.computeCoc7Derived({ ...base, str: 100, siz: 100 }).db,
        build: coc7Sheet.computeCoc7Derived({ ...base, str: 100, siz: 100 }).build,
      },
      { db: "+1d6", build: 2 },
    );
    assert.deepEqual(
      {
        db: coc7Sheet.computeCoc7Derived({ ...base, str: 150, siz: 140 }).db,
        build: coc7Sheet.computeCoc7Derived({ ...base, str: 150, siz: 140 }).build,
      },
      { db: "+3d6", build: 4 },
    );
  });

  it("rolls CoC7 attributes within 3d6*5 and (2d6+6)*5 bounds", () => {
    assert.deepEqual(coc7Sheet.rollCoc7Stats(() => 0), {
      str: 15,
      con: 15,
      siz: 40,
      dex: 15,
      app: 15,
      int: 40,
      pow: 15,
      edu: 40,
      luck: 15,
    });

    const maxStats = coc7Sheet.rollCoc7Stats(() => 0.9999);
    assert.deepEqual(maxStats, {
      str: 90,
      con: 90,
      siz: 90,
      dex: 90,
      app: 90,
      int: 90,
      pow: 90,
      edu: 90,
      luck: 90,
    });

    assert.deepEqual(coc7Sheet.deriveCoc7Status(maxStats, 0), {
      hp: 18,
      maxHp: 18,
      mp: 18,
      maxMp: 18,
      san: 90,
      maxSan: 99,
    });
  });

  it("validates CoC7 schema strictly and parses/formats JSON cleanly", () => {
    assert.equal(coc7Sheet.validateCoc7Data({}).valid, true);
    assert.equal(
      coc7Sheet.validateCoc7Data(coc7Sheet.serializeCoc7Data(coc7Sheet.createDefaultCoc7Data()))
        .valid,
      true,
    );
    assert.equal(coc7Sheet.validateCoc7Data([]).valid, false);
    assert.equal(
      coc7Sheet.validateCoc7Data({
        ...coc7Sheet.serializeCoc7Data(coc7Sheet.createDefaultCoc7Data()),
        unknownTopKey: 123,
      }).valid,
      false,
    );
    assert.equal(
      coc7Sheet.validateCoc7Data({
        ...coc7Sheet.serializeCoc7Data(coc7Sheet.createDefaultCoc7Data()),
        cocRule: 6,
      }).valid,
      false,
    );
    assert.equal(
      coc7Sheet.validateCoc7Data({
        ...coc7Sheet.serializeCoc7Data(coc7Sheet.createDefaultCoc7Data()),
        status: { hp: 10 },
      }).valid,
      false,
    );

    assert.equal(coc7Sheet.formatRuleDataJson(null), "{}");
    assert.equal(coc7Sheet.parseRuleDataJson("").ok, false);
    assert.equal(coc7Sheet.parseRuleDataJson("[]").ok, false);
    assert.equal(coc7Sheet.parseRuleDataJson("{bad").ok, false);
    assert.deepEqual(coc7Sheet.parseRuleDataJson('{"cocRule":2}'), {
      ok: true,
      value: { cocRule: 2 },
    });
  });
});

describe("dist/window build artifacts & worker sandbox hygiene", () => {
  it("verifies dist/window/sheet.js and character-editor.js exist, are < 1 MiB, and omit DOM/host deps", () => {
    const bundles = ["dist/window/sheet.js", "dist/window/character-editor.js"];
    for (const rel of bundles) {
      const fullPath = path.join(rootDir, rel);
      assert.equal(existsSync(fullPath), true, `missing built bundle ${rel}`);
      const size = statSync(fullPath).size;
      assert.equal(size > 0 && size < MAX_WINDOW_FILE_BYTES, true, `${rel} size ${size} out of bounds`);

      const code = readFileSync(fullPath, "utf8");
      assert.equal(code.includes("react-dom"), false, `${rel} must not bundle react-dom`);
      assert.equal(code.includes("WebHost"), false, `${rel} must not bundle doormaker host`);
      assert.equal(/\bdocument\./.test(code), false, `${rel} must not reference document.*`);
    }

    assert.equal(existsSync(path.join(rootDir, "window")), false, "legacy plugin/window/ must be deleted");
    assert.equal(existsSync(path.join(rootDir, "dist/window/index.html")), false);

    // Ensure window-src has zero document./window. references and zero Unicode emojis
    const emojiRe = /\p{Extended_Pictographic}/u;
    for (const srcRel of [
      "window-src/coc7Sheet.ts",
      "window-src/SheetApp.tsx",
      "window-src/sheet.tsx",
      "window-src/CharacterEditorApp.tsx",
      "window-src/character-editor.tsx",
    ]) {
      const src = readFileSync(path.join(rootDir, srcRel), "utf8");
      assert.equal(/\bdocument\./.test(src), false, `${srcRel} must not use document.`);
      assert.equal(/\bwindow\./.test(src), false, `${srcRel} must not use window.`);
      assert.equal(emojiRe.test(src), false, `${srcRel} must not contain Unicode emoji`);
    }
  });
});

describe("SheetApp - Doormaker rendering & bridge RPC integration", () => {
  it("loads focused character, renders full sheet tree, and handles actions, whisper members, revision conflict & focusCharacter push", async () => {
    const rpcCalls = [];
    let failNextStWithConflict = false;

    const charactersById = {
      "rc-1": {
        revision: "3",
        data: {
          basic: { occupation: "私家侦探", age: "30", homeland: "波士顿" },
          stats: { str: 65, con: 60, siz: 65, dex: 70, app: 55, int: 75, pow: 65, edu: 70, luck: 50 },
          status: { hp: 11, maxHp: 12, mp: 13, maxMp: 13, san: 60, maxSan: 94 },
          skills: { 侦查: 75, 图书馆使用: 60 },
        },
        derived: { db: "+1d4", build: 1 },
      },
      "rc-2": {
        revision: "5",
        data: {
          basic: { occupation: "民俗学者", age: "28", homeland: "阿卡姆" },
          stats: { str: 50, con: 55, siz: 60, dex: 60, app: 65, int: 80, pow: 70, edu: 85, luck: 60 },
          status: { hp: 10, maxHp: 11, mp: 14, maxMp: 14, san: 68, maxSan: 99 },
          skills: { 图书馆使用: 80, 聆听: 55 },
        },
        derived: { db: "0", build: 0 },
      },
    };

    const host = setupHostApp(runtimeHarness.SheetApp, (method, input) => {
      rpcCalls.push({ method, input });
      if (method === "context") {
        return {
          viewerUserId: "u-pl1",
          view: {
            viewerUserId: "u-pl1",
            members: [
              { userId: "u-kp", name: "守密人", isOwner: true },
              { userId: "u-pl1", name: "调查员甲", isOwner: false },
            ],
            characters: [
              {
                roomCharacterId: "rc-1",
                ruleId: "coc7",
                revision: "3",
                canAct: true,
                presentation: { name: "林探长" },
              },
              {
                roomCharacterId: "rc-2",
                ruleId: "coc7",
                revision: "5",
                canAct: true,
                presentation: { name: "顾教授" },
              },
            ],
          },
        };
      }
      if (method === "query") {
        const id = input?.input?.roomCharacterId;
        return charactersById[id];
      }
      if (method === "subscribe" || method === "close") {
        return { ok: true };
      }
      if (method === "invoke") {
        if (failNextStWithConflict && input?.targetAction === "coc7.st") {
          failNextStWithConflict = false;
          throw new Error("revision_conflict");
        }
        return { status: "completed" };
      }
      throw new Error(`unexpected rpc ${method}`);
    });

    try {
      host.sendInit({ focusCharacterId: "rc-2" });
      await flushMicrotasks();

      const fullText = collectTreeText(host.store, 0);
      assert.equal(fullText.includes("CoC 7th"), true);
      assert.equal(fullText.includes("顾教授"), true);
      assert.equal(fullText.includes("民俗学者 · 28岁 · 阿卡姆"), true);
      assert.equal(fullText.includes("图书馆使用"), true);
      assert.equal(fullText.includes("调查员角色卡已就绪"), true);

      const elements = getAllElementNodes(host.store);
      const meters = elements.filter((n) => n.type === "Meter");
      assert.equal(meters.length, 3);
      assert.deepEqual(
        meters.map((m) => [m.props.label, m.props.tone, m.props.value, m.props.max]),
        [
          ["HP 生命", "danger", 10, 11],
          ["MP 魔法", "accent", 14, 14],
          ["SAN 理智", "warning", 68, 99],
        ],
      );

      // Click stat button (智力 INT) -> coc7.check
      const intBtn = elements.find(
        (n) => n.type === "Button" && getNodeText(host.store, n).includes("智力 INT"),
      );
      assert.ok(intBtn, "expected INT stat button");
      host.dispatchEvent(intBtn.id, "onClick");
      await flushMicrotasks();

      const checkCall = rpcCalls.find(
        (c) => c.method === "invoke" && c.input?.targetAction === "coc7.check",
      );
      assert.ok(checkCall, "expected coc7.check invoke");
      assert.deepEqual(checkCall.input.structuredInput, {
        roomCharacterId: "rc-2",
        skill: "int",
      });
      assert.deepEqual(checkCall.input.audience, { kind: "room" });

      // Click HP -1 -> coc7.st
      const minusBtn = elements.find((n) => n.type === "Button" && n.props.label === "-1");
      assert.ok(minusBtn, "expected -1 button");
      host.dispatchEvent(minusBtn.id, "onClick");
      await flushMicrotasks();

      const stCall = rpcCalls.find(
        (c) => c.method === "invoke" && c.input?.targetAction === "coc7.st",
      );
      assert.ok(stCall, "expected coc7.st invoke");
      assert.deepEqual(stCall.input.structuredInput, {
        roomCharacterId: "rc-2",
        expectedRevision: "5",
        changes: { hp: { op: "add", value: -1 } },
      });

      // Switch audience to 'members' -> Checkbox nodes appear and whisper invocation includes selected member
      const audienceSelect = elements.find(
        (n) => n.type === "Select" && n.props.ariaLabel === "帷幕",
      );
      assert.ok(audienceSelect, "expected audience select");
      host.dispatchEvent(audienceSelect.id, "onChange", "members");
      await flushMicrotasks();

      const checkboxes = getAllElementNodes(host.store).filter((n) => n.type === "Checkbox");
      assert.equal(checkboxes.length, 2);
      assert.equal(checkboxes[0].props.label.includes("KP"), true);
      assert.equal(checkboxes[1].props.label.includes("我"), true);

      host.dispatchEvent(checkboxes[0].id, "onChange", true);
      await flushMicrotasks();

      // Madness shortcut (.ti) with selected whisper member
      const tiBtn = getAllElementNodes(host.store).find(
        (n) => n.type === "Button" && n.props.label === "即时疯狂 .ti",
      );
      assert.ok(tiBtn, "expected .ti button");
      host.dispatchEvent(tiBtn.id, "onClick");
      await flushMicrotasks();

      const madnessCall = rpcCalls.find(
        (c) => c.method === "invoke" && c.input?.targetAction === "coc7.madness",
      );
      assert.ok(madnessCall, "expected coc7.madness invoke");
      assert.deepEqual(madnessCall.input.structuredInput, { kind: "temporary" });
      assert.deepEqual(madnessCall.input.audience, { kind: "members", memberIds: ["u-kp"] });

      // revision_conflict triggers automatic refresh
      const contextCountBefore = rpcCalls.filter((c) => c.method === "context").length;
      failNextStWithConflict = true;
      const hpMinusNow = getAllElementNodes(host.store).find(
        (n) => n.type === "Button" && n.props.label === "-1",
      );
      host.dispatchEvent(hpMinusNow.id, "onClick");
      await flushMicrotasks();
      assert.equal(
        rpcCalls.filter((c) => c.method === "context").length > contextCountBefore,
        true,
        "expected refresh after revision_conflict",
      );

      // hostPush focusCharacter switches active card to rc-1
      host.sendPush("focusCharacter", { roomCharacterId: "rc-1" });
      await flushMicrotasks();
      assert.equal(collectTreeText(host.store, 0).includes("林探长"), true);

      // Close button calls bridge.call('close')
      const closeBtn = getAllElementNodes(host.store).find(
        (n) => n.type === "Button" && n.props.label === "关闭",
      );
      assert.ok(closeBtn, "expected close button");
      host.dispatchEvent(closeBtn.id, "onClick");
      await flushMicrotasks();
      assert.equal(rpcCalls.some((c) => c.method === "close"), true);
    } finally {
      host.cleanup();
    }
  });
});

describe("CharacterEditorApp - Doormaker rendering, tabs, .st import & JSON validation", () => {
  it("syncs initialData from init, emits characterEditor.change, supports .st import, JSON tab guard, and setDisabled push", async () => {
    const changeEvents = [];

    const host = setupHostApp(runtimeHarness.CharacterEditorApp, (method, input) => {
      if (method === "characterEditor.change") {
        changeEvents.push(input);
        return { ok: true };
      }
      throw new Error(`unexpected rpc ${method}`);
    });

    try {
      await flushMicrotasks();
      // Initial default sync emitted
      assert.equal(changeEvents.length >= 1, true);
      assert.equal(changeEvents[changeEvents.length - 1].valid, true);

      // Host delivers real initialData via init
      host.sendInit({
        initialData: {
          basic: { occupation: "考古学家", age: "34" },
          stats: { str: 55, con: 60, siz: 65, dex: 60, app: 50, int: 80, pow: 70, edu: 85, luck: 55 },
          status: { hp: 12, maxHp: 12, mp: 14, maxMp: 14, san: 70, maxSan: 99 },
          skills: { 侦查: 65 },
          cocRule: 2,
        },
        disabled: false,
      });
      await flushMicrotasks();

      const afterInit = changeEvents[changeEvents.length - 1];
      assert.equal(afterInit.valid, true);
      assert.equal(afterInit.data.basic.occupation, "考古学家");
      assert.equal(afterInit.data.skills["侦查"], 65);

      const elements = getAllElementNodes(host.store);
      const tabs = elements.find((n) => n.type === "Tabs");
      assert.ok(tabs, "expected Tabs primitive");
      assert.equal(tabs.props.value, "visual");

      // Click quick-add skill button (聆听 20)
      const listenBtn = elements.find((n) => n.type === "Button" && n.props.label === "聆听 20");
      assert.ok(listenBtn, "expected quick-add skill button for 聆听");
      host.dispatchEvent(listenBtn.id, "onClick");
      await flushMicrotasks();
      assert.equal(changeEvents[changeEvents.length - 1].data.skills["聆听"], 20);

      // Switch to .st tab, enter .st string, apply
      host.dispatchEvent(tabs.id, "onChange", "st");
      await flushMicrotasks();

      const stTextarea = getAllElementNodes(host.store).find((n) => n.type === "Textarea");
      assert.ok(stTextarea, "expected .st Textarea");
      host.dispatchEvent(stTextarea.id, "onChange", ".st 图书馆75 潜行45");
      await flushMicrotasks();

      assert.equal(collectTreeText(host.store, 0).includes("解析预览"), true);
      const applyStBtn = getAllElementNodes(host.store).find(
        (n) => n.type === "Button" && n.props.label === "应用到车卡表单并预览",
      );
      assert.ok(applyStBtn, "expected apply .st button");
      host.dispatchEvent(applyStBtn.id, "onClick");
      await flushMicrotasks();

      const afterSt = changeEvents[changeEvents.length - 1];
      assert.equal(afterSt.data.skills["图书馆使用"], 75);
      assert.equal(afterSt.data.skills["潜行"], 45);
      const tabsAfterSt = getAllElementNodes(host.store).find((n) => n.type === "Tabs");
      assert.equal(tabsAfterSt.props.value, "visual");

      // Switch to JSON tab, write invalid JSON -> valid becomes false and tab switch is blocked
      host.dispatchEvent(tabsAfterSt.id, "onChange", "json");
      await flushMicrotasks();

      const jsonTextarea = getAllElementNodes(host.store).find((n) => n.type === "Textarea");
      assert.ok(jsonTextarea, "expected JSON Textarea");
      host.dispatchEvent(jsonTextarea.id, "onChange", "{ invalid json");
      await flushMicrotasks();

      const invalidEmit = changeEvents[changeEvents.length - 1];
      assert.equal(invalidEmit.valid, false);
      assert.equal(invalidEmit.errors.length > 0, true);

      const tabsDuringJson = getAllElementNodes(host.store).find((n) => n.type === "Tabs");
      host.dispatchEvent(tabsDuringJson.id, "onChange", "visual");
      await flushMicrotasks();

      const tabsBlocked = getAllElementNodes(host.store).find((n) => n.type === "Tabs");
      assert.equal(tabsBlocked.props.value, "json", "invalid JSON must block switching away");

      // Fix JSON to valid object -> switching back to visual succeeds
      const validJson = JSON.stringify({
        stats: { str: 70, con: 60, siz: 65, dex: 60, app: 50, int: 80, pow: 70, edu: 85, luck: 55 },
        status: { hp: 12, maxHp: 12, mp: 14, maxMp: 14, san: 70, maxSan: 99 },
        skills: { 侦查: 80 },
        cocRule: 1,
      });
      host.dispatchEvent(jsonTextarea.id, "onChange", validJson);
      await flushMicrotasks();
      assert.equal(changeEvents[changeEvents.length - 1].valid, true);

      host.dispatchEvent(tabsBlocked.id, "onChange", "visual");
      await flushMicrotasks();
      const tabsRecovered = getAllElementNodes(host.store).find((n) => n.type === "Tabs");
      assert.equal(tabsRecovered.props.value, "visual");
      assert.equal(changeEvents[changeEvents.length - 1].data.stats.str, 70);
      assert.equal(changeEvents[changeEvents.length - 1].data.cocRule, 1);

      // hostPush setDisabled disables controls
      host.sendPush("setDisabled", { disabled: true });
      await flushMicrotasks();
      const rollBtn = getAllElementNodes(host.store).find(
        (n) => n.type === "Button" && n.props.label === "随机属性",
      );
      assert.equal(rollBtn.props.disabled, true);
    } finally {
      host.cleanup();
    }
  });
});
