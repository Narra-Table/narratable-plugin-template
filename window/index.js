'use strict';
(function () {
  const $ = (sel) => document.querySelector(sel);
  let nonce = null;
  let seq = 0;
  let context = null;
  let activeCard = null;
  let submitting = false;
  const pending = new Map();

  const STAT_LIST = [
    ['str', '力量 STR'],
    ['con', '体质 CON'],
    ['siz', '体型 SIZ'],
    ['dex', '敏捷 DEX'],
    ['app', '外貌 APP'],
    ['int', '智力 INT'],
    ['pow', '意志 POW'],
    ['edu', '教育 EDU'],
    ['luck', '幸运 LUCK'],
  ];

  const ERROR_MESSAGES = {
    revision_conflict: '角色卡已在其他位置更新，已为您同步最新数据，请重新操作',
    binding_changed: '房间规则插件版本已变更，请重新加载规则窗口',
    capability_denied: '当前权限或帷幕模式下无法执行该操作',
    bridge_timeout: '与宿主窗口通信超时，请稍后重试',
    plugin_error: '规则执行未通过，请检查输入格式或角色卡数据边界',
    execution_timeout: '规则执行超时，请稍后重试',
    execution_expired: '动作执行已过期，请稍后重试',
    effect_too_large: '角色卡变更数据超出上限',
    invalid_effect: '输出内容超出规则限制',
    invalid_plugin_output: '插件返回结果格式异常',
    invalid_input: '提交的参数格式无效，请检查输入',
    forbidden: '您没有操作该调查员角色卡的权限',
    unauthorized: '登录状态已失效，请刷新页面后重试',
    not_found: '未找到对应的房间或调查员角色卡',
    space_frozen: '当前空间规则版本已冻结，无法执行此操作',
    rate_limited: '操作过于频繁，请稍后再试',
    too_many_requests: '操作过于频繁，请稍后再试',
    context_failed: '获取房间角色上下文失败，请稍后重试',
    query_failed: '读取调查员角色卡失败，请稍后重试',
    invoke_failed: '提交规则动作失败，请稍后重试',
    invalid_bridge_request: '窗口通信请求格式无效，请重载窗口',
    invalid_bridge_input: '窗口通信参数无效，请重载窗口',
    unsupported_bridge_method: '当前宿主不支持该窗口操作',
    bridge_error: '窗口通信异常，请稍后重试',
  };

  function friendlyError(err) {
    const raw = err && typeof err.message === 'string' ? err.message.trim() : String(err || '');
    if (!raw) return '操作未能完成，请稍后重试';
    if (ERROR_MESSAGES[raw]) return ERROR_MESSAGES[raw];
    for (const code of Object.keys(ERROR_MESSAGES)) {
      if (raw.includes(code)) return ERROR_MESSAGES[code];
    }
    if (/^[a-z0-9_.:-]+$/i.test(raw)) {
      return '操作未能完成，请稍后重试';
    }
    return raw;
  }

  function setStatus(msg) {
    $('#statusBar').textContent = typeof msg === 'string' ? msg : JSON.stringify(msg);
  }

  function syncActionButtons() {
    const enabled = Boolean(activeCard && activeCard.canAct) && !submitting;
    document.querySelectorAll('[data-delta],[data-sc],.stat-btn,.skill-btn').forEach((el) => {
      el.disabled = !enabled;
    });
    $('#scSubmit').disabled = !enabled;
    $('#stSubmit').disabled = !enabled;
  }

  function call(method, input) {
    return new Promise((resolve, reject) => {
      const id = String(++seq);
      pending.set(id, { resolve, reject });
      parent.postMessage({ id, nonce, method, input: input || {} }, '*');
      setTimeout(() => {
        if (pending.delete(id)) reject(new Error('bridge_timeout'));
      }, 10000);
    });
  }

  function currentAudience() {
    return { kind: $('#audienceSelect').value || 'room' };
  }

  const RECEIPT_STATUS_LABELS = {
    queued: '已进入队列',
    running: '执行中',
    completed: '已完成',
  };

  const ACTION_LABELS = {
    'coc7.check': '属性/技能检定',
    'coc7.sanCheck': '理智检定',
    'coc7.st': '属性录卡更新',
    'coc7.roll': '掷骰',
  };

  async function invokeAction(targetAction, structuredInput) {
    if (submitting) return false;
    submitting = true;
    syncActionButtons();
    try {
      const receipt = await call('invoke', {
        clientOperationId: crypto.randomUUID(),
        targetAction,
        structuredInput,
        audience: currentAudience(),
      });
      const actionText = ACTION_LABELS[targetAction] || '规则动作';
      const statusText = (receipt && RECEIPT_STATUS_LABELS[receipt.status]) || '已受理';
      setStatus('已提交' + actionText + ' · ' + statusText);
      return true;
    } catch (err) {
      if (err && typeof err.message === 'string' && err.message.includes('revision_conflict')) {
        refresh().catch(() => {});
      }
      throw err;
    } finally {
      submitting = false;
      syncActionButtons();
    }
  }

  function pct(cur, max) {
    if (!max || max <= 0) return '0%';
    return Math.max(0, Math.min(100, Math.round((cur / max) * 100))) + '%';
  }

  function renderSkills() {
    const grid = $('#skillsGrid');
    grid.replaceChildren();
    if (!activeCard || !activeCard.data || !activeCard.data.skills) return;
    const q = ($('#skillFilter').value || '').trim().toLowerCase();
    const entries = Object.entries(activeCard.data.skills).sort((a, b) => b[1] - a[1]);
    const canAct = Boolean(activeCard.canAct) && !submitting;
    for (const [name, val] of entries) {
      if (q && !name.toLowerCase().includes(q)) continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'skill-btn';
      btn.disabled = !canAct;
      const label = document.createElement('span');
      label.textContent = name;
      const score = document.createElement('strong');
      score.textContent = String(val);
      btn.append(label, score);
      btn.onclick = () => triggerCheck(name);
      grid.append(btn);
    }
    if (!grid.children.length) {
      const empty = document.createElement('span');
      empty.className = 'muted';
      empty.textContent = '暂无匹配技能，可在下方输入 .st 添加';
      grid.append(empty);
    }
  }

  async function loadSelectedCharacter() {
    const id = $('#characterSelect').value;
    if (!id || !context) {
      activeCard = null;
      $('#cardBody').hidden = true;
      $('#emptyState').hidden = false;
      syncActionButtons();
      return;
    }
    const listItem = (context.view.characters || []).find((c) => c.roomCharacterId === id);
    if (!listItem) return;
    const queried = await call('query', { name: 'coc7.character', input: { roomCharacterId: id } });
    activeCard = {
      ...listItem,
      revision: queried.revision,
      data: queried.data || {},
      derived: queried.derived || { db: '0', build: 0 },
    };

    $('#emptyState').hidden = true;
    $('#cardBody').hidden = false;
    $('#revBadge').textContent = 'rev ' + activeCard.revision + (activeCard.canAct ? ' · 可控' : ' · 只读');
    $('#charName').textContent = listItem.presentation.name;
    const basic = activeCard.data.basic || {};
    const metaParts = [];
    if (basic.occupation) metaParts.push(basic.occupation);
    if (basic.age) metaParts.push(basic.age + '岁');
    if (basic.homeland) metaParts.push(basic.homeland);
    $('#charMeta').textContent = metaParts.join(' · ') || '调查员档案';
    $('#derivedDb').textContent = activeCard.derived.db;
    $('#derivedBuild').textContent = String(activeCard.derived.build);

    const st = activeCard.data.status || {};
    const hp = st.hp ?? 0;
    const maxHp = st.maxHp ?? 0;
    const mp = st.mp ?? 0;
    const maxMp = st.maxMp ?? 0;
    const san = st.san ?? 0;
    const maxSan = st.maxSan ?? 0;
    $('#hpText').textContent = hp + ' / ' + maxHp;
    $('#mpText').textContent = mp + ' / ' + maxMp;
    $('#sanText').textContent = san + ' / ' + maxSan;
    $('#hpBar').style.width = pct(hp, maxHp);
    $('#mpBar').style.width = pct(mp, maxMp);
    $('#sanBar').style.width = pct(san, maxSan);

    const stats = activeCard.data.stats || {};
    const canAct = Boolean(activeCard.canAct) && !submitting;
    const statsGrid = $('#statsGrid');
    statsGrid.replaceChildren();
    for (const [key, title] of STAT_LIST) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'stat-btn';
      btn.disabled = !canAct;
      const sp = document.createElement('span');
      sp.textContent = title;
      const val = document.createElement('strong');
      val.textContent = String(stats[key] ?? 0);
      btn.append(sp, val);
      btn.onclick = () => triggerCheck(key);
      statsGrid.append(btn);
    }

    renderSkills();
    syncActionButtons();
  }

  async function refresh() {
    const prev = $('#characterSelect').value;
    context = await call('context');
    const cards = (context.view.characters || []).filter((c) => c.ruleId === 'coc7');
    const select = $('#characterSelect');
    select.replaceChildren();
    for (const c of cards) {
      const opt = document.createElement('option');
      opt.value = c.roomCharacterId;
      opt.textContent = c.presentation.name + (c.canAct ? ' [可控]' : '') + ' · rev ' + c.revision;
      select.append(opt);
    }
    if (cards.some((c) => c.roomCharacterId === prev)) {
      select.value = prev;
    } else {
      const mine = cards.find((c) => c.canAct);
      if (mine) select.value = mine.roomCharacterId;
    }
    await loadSelectedCharacter();
  }

  async function triggerCheck(skill) {
    if (!activeCard || !activeCard.canAct || submitting) return;
    try {
      const bp = Number($('#bpSelect').value) || 0;
      const bonus = Number($('#bonusInput').value) || 0;
      const structuredInput = {
        roomCharacterId: activeCard.roomCharacterId,
        skill,
      };
      if (bp) structuredInput.bp = bp;
      if (bonus) structuredInput.bonus = bonus;
      await invokeAction('coc7.check', structuredInput);
    } catch (e) {
      setStatus('检定失败：' + friendlyError(e));
    }
  }

  async function triggerSanCheck(exprPair) {
    if (!activeCard || !activeCard.canAct || submitting) return;
    const parts = (exprPair || '').trim().split('/');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      setStatus('SC 格式需为 成功损失/失败损失，例如 1/1d6');
      return;
    }
    try {
      await invokeAction('coc7.sanCheck', {
        roomCharacterId: activeCard.roomCharacterId,
        expectedRevision: activeCard.revision,
        successLoss: parts[0].trim(),
        failLoss: parts[1].trim(),
      });
    } catch (e) {
      setStatus('理智检定失败：' + friendlyError(e));
    }
  }

  function mergeStChange(prev, next) {
    if (!prev || next.op === 'set') {
      return { op: next.op, value: next.value };
    }
    if (prev.op === 'add') {
      return { op: 'add', value: prev.value + next.value };
    }
    return { op: 'set', value: Math.max(0, prev.value + next.value) };
  }

  $('#characterSelect').onchange = () => loadSelectedCharacter().catch((e) => setStatus(friendlyError(e)));
  $('#skillFilter').oninput = () => renderSkills();

  document.querySelectorAll('[data-delta]').forEach((btn) => {
    btn.onclick = async () => {
      if (!activeCard || !activeCard.canAct || submitting) return;
      const [field, deltaStr] = btn.dataset.delta.split(':');
      try {
        await invokeAction('coc7.st', {
          roomCharacterId: activeCard.roomCharacterId,
          expectedRevision: activeCard.revision,
          changes: { [field]: { op: 'add', value: Number(deltaStr) } },
        });
      } catch (e) {
        setStatus('更新状态失败：' + friendlyError(e));
      }
    };
  });

  document.querySelectorAll('[data-sc]').forEach((btn) => {
    btn.onclick = () => triggerSanCheck(btn.dataset.sc);
  });
  $('#scSubmit').onclick = () => triggerSanCheck($('#scCustom').value);

  $('#stForm').onsubmit = async (e) => {
    e.preventDefault();
    if (!activeCard || !activeCard.canAct || submitting) return;
    const raw = ($('#stInput').value || '').replace(/^[.。]st\s*/i, '').replace(/\s+/g, '');
    const changes = {};
    const re = /([^\d+-]+)([+-]?)(\d+)/g;
    let m;
    let count = 0;
    while ((m = re.exec(raw)) !== null) {
      const k = m[1].trim();
      const sign = m[2];
      const v = parseInt(m[3], 10);
      if (!k) continue;
      count++;
      const normKey = /^[a-zA-Z]+$/.test(k) ? k.toLowerCase() : k;
      const next = sign === '+' ? { op: 'add', value: v } : sign === '-' ? { op: 'add', value: -v } : { op: 'set', value: v };
      changes[normKey] = mergeStChange(changes[normKey], next);
    }
    if (!count) {
      setStatus('请输入有效属性对，如 侦查75 或 hp-2');
      return;
    }
    if (Object.keys(changes).length > 32) {
      setStatus('单次最多修改 32 项属性');
      return;
    }
    try {
      const ok = await invokeAction('coc7.st', {
        roomCharacterId: activeCard.roomCharacterId,
        expectedRevision: activeCard.revision,
        changes,
      });
      if (ok) {
        $('#stInput').value = '';
      }
    } catch (err) {
      setStatus('录卡修改失败：' + friendlyError(err));
    }
  };

  $('#closeBtn').onclick = () => call('close').catch(() => {});

  window.addEventListener('message', async (event) => {
    if (event.source !== parent) return;
    const m = event.data;
    if (!m || typeof m !== 'object') return;
    if (m.type === 'bridge.init' && !nonce) {
      nonce = m.nonce;
      try {
        await refresh();
        await call('subscribe');
        setStatus('调查员角色卡已就绪');
      } catch (e) {
        setStatus('初始化失败：' + friendlyError(e));
      }
      return;
    }
    if (m.nonce !== nonce) return;
    if (m.type === 'bridge.changed') {
      await refresh().catch((e) => setStatus(friendlyError(e)));
      return;
    }
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.error) p.reject(new Error(typeof m.error === 'string' ? m.error : (m.error.code || 'bridge_error')));
    else p.resolve(m.result);
  });
})();
