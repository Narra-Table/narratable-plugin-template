# narratable-plugin-coc7

故桌（NarraTable）v2 插件契约下的 **克苏鲁的呼唤 第 7 版（CoC 7th）** 首发规则插件与沙箱调查员人物卡窗口工程。

## 目录结构

| 路径 | 作用 |
| :--- | :--- |
| `manifest.json` | v2 插件清单（声明 `pluginId: "coc7"`、`capabilities`: `character.read`/`character.write`/`random.draw`/`chat.result`、`actions`、`queries`、`listeners` 与 `windowId: "sheet"`） |
| `ntp.d.ts` | v2 Goja 宿主运行时 `PluginCpi` 类型契约声明（`canWriteShared`、`readCharacter`、`writeCharacter`、`roll`、`reply`） |
| `src/dice.ts` | 确定性骰点表达式求值器（多骰、四则运算、括号、一元正负号、深度/安全整数边界检查及 CoC7 奖惩骰 `b`/`p`） |
| `src/coc7.ts` | CoC 7th 规则核心（空壳角色 `{}` 校验与归一化、属性/技能同义词表、衍生值计算、0–5 档房规判定、基础指令 `.r`/`.rd`/`.ra`/`.rc`/`.sc`/`.st`） |
| `src/index.ts` | 插件入口（导出 `validate`、`normalizeCardData`、`parse`、`character` 及各动作 `describe*`/处理器，构建为 IIFE 全局 `plugin`） |
| `window/` | 离线自包含的调查员人物卡沙箱窗口（`windowId: "sheet"`，`index.html`、`style.css`、`index.js`），经 `postMessage` 桥与宿主通信 |
| `test/` | 基于 `node:test` 与 `node:assert/strict` 的规则与骰式求值单元测试 |
| `build.mjs` | 清理 `dist/` 并使用 `esbuild` 打包 IIFE（`globalName: "plugin"`）产物 `plugin.js`，连同 `manifest.json` 与 `window/` 输出至 `dist/` |

## 类型检查、测试与构建

```sh
pnpm test
pnpm build
pnpm check
```

构建产物位于 `dist/`（含 `manifest.json`、`plugin.js` 与 `window/`），可直接同步至 `narra-table-server/plugins/coc7` 作为受信任内置规则插件运行。

## 许可

本项目以 [MIT](LICENSE) 协议发布。
