import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Badge,
  Box,
  Button,
  Checkbox,
  Divider,
  Grid,
  Input,
  Meter,
  Panel,
  Row,
  Section,
  Select,
  Stack,
  Text,
  useDoormakerBridge,
  type SelectOption,
} from 'doormaker';

type AudienceMode = 'room' | 'self_and_kp' | 'kp' | 'members';

interface RawMember {
  userId?: string;
  memberId?: string;
  id?: string;
  name?: string;
  displayName?: string;
  username?: string;
  isOwner?: boolean;
}

interface RoomMember {
  id: string;
  label: string;
  isOwner: boolean;
}

interface RoomCharacterSummary {
  roomCharacterId: string;
  ruleId: string;
  revision: string | number;
  canAct?: boolean;
  presentation?: {
    name?: string;
  };
}

interface WindowContextResult {
  viewerUserId?: string;
  view?: {
    viewerUserId?: string;
    members?: RawMember[];
    characters?: RoomCharacterSummary[];
  };
}

interface QueriedCardData {
  basic?: Record<string, string>;
  stats?: Record<string, number>;
  status?: Record<string, number>;
  skills?: Record<string, number>;
}

interface QueriedCharacterResult {
  revision: string | number;
  data?: QueriedCardData;
  derived?: {
    db?: string;
    build?: number;
  };
}

interface ActiveCard extends RoomCharacterSummary {
  data: QueriedCardData;
  derived: {
    db: string;
    build: number;
  };
}

interface InvokeReceipt {
  status?: string;
}

interface SheetInitialProps {
  focusCharacterId?: string;
}

interface StChangeEntry {
  op: 'set' | 'add';
  value: number;
}

const STAT_LIST: readonly (readonly [string, string])[] = [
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

const AUDIENCE_OPTIONS: SelectOption[] = [
  { value: 'room', label: '公开 · 全房间' },
  { value: 'self_and_kp', label: '暗骰 · 本人 + KP' },
  { value: 'kp', label: '盲骰 · 仅 KP' },
  { value: 'members', label: '指定成员私语' },
];

const BP_OPTIONS: SelectOption[] = [
  { value: '0', label: '常规 0' },
  { value: '1', label: '奖励骰 +1B' },
  { value: '2', label: '奖励骰 +2B' },
  { value: '-1', label: '惩罚骰 -1P' },
  { value: '-2', label: '惩罚骰 -2P' },
];

const ERROR_MESSAGES: Readonly<Record<string, string>> = {
  revision_conflict: '角色卡已在其他位置更新，已同步最新数据，请重新操作',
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
  forbidden: '没有操作该调查员角色卡的权限',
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

const RECEIPT_STATUS_LABELS: Readonly<Record<string, string>> = {
  queued: '已进入队列',
  running: '执行中',
  completed: '已完成',
};

const ACTION_LABELS: Readonly<Record<string, string>> = {
  'coc7.check': '属性/技能检定',
  'coc7.sanCheck': '理智检定',
  'coc7.st': '属性录卡更新',
  'coc7.stShow': '属性查看',
  'coc7.growth': '幕间成长检定',
  'coc7.madness': '疯狂症状抽取',
  'coc7.roll': '掷骰',
};

function friendlyError(err: unknown): string {
  const raw =
    err instanceof Error && typeof err.message === 'string'
      ? err.message.trim()
      : typeof err === 'string'
        ? err.trim()
        : String(err ?? '').trim();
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

function makeOperationId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `op-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function getViewerUserId(ctx: WindowContextResult | null): string {
  if (!ctx || typeof ctx !== 'object') return '';
  if (typeof ctx.viewerUserId === 'string' && ctx.viewerUserId.trim()) {
    return ctx.viewerUserId.trim();
  }
  if (ctx.view && typeof ctx.view.viewerUserId === 'string' && ctx.view.viewerUserId.trim()) {
    return ctx.view.viewerUserId.trim();
  }
  return '';
}

function extractRoomMembers(ctx: WindowContextResult | null): RoomMember[] {
  const raw = ctx?.view && Array.isArray(ctx.view.members) ? ctx.view.members : [];
  const seen = new Set<string>();
  const out: RoomMember[] = [];
  for (const m of raw) {
    if (!m || typeof m !== 'object') continue;
    const id =
      typeof m.userId === 'string' && m.userId.trim()
        ? m.userId.trim()
        : typeof m.memberId === 'string' && m.memberId.trim()
          ? m.memberId.trim()
          : typeof m.id === 'string' && m.id.trim()
            ? m.id.trim()
            : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label =
      (typeof m.name === 'string' && m.name.trim()) ||
      (typeof m.displayName === 'string' && m.displayName.trim()) ||
      (typeof m.username === 'string' && m.username.trim()) ||
      id;
    out.push({ id, label, isOwner: Boolean(m.isOwner) });
  }
  return out;
}

function mergeStChange(prev: StChangeEntry | undefined, next: StChangeEntry): StChangeEntry {
  if (!prev || next.op === 'set') {
    return { op: next.op, value: next.value };
  }
  if (prev.op === 'add') {
    return { op: 'add', value: prev.value + next.value };
  }
  return { op: 'set', value: Math.max(0, prev.value + next.value) };
}

function extractFocusCharacterId(payload: unknown): string {
  if (typeof payload === 'string') return payload.trim();
  if (payload && typeof payload === 'object') {
    const rec = payload as Record<string, unknown>;
    if (typeof rec.roomCharacterId === 'string' && rec.roomCharacterId.trim()) {
      return rec.roomCharacterId.trim();
    }
    if (typeof rec.focusCharacterId === 'string' && rec.focusCharacterId.trim()) {
      return rec.focusCharacterId.trim();
    }
  }
  return '';
}

export function SheetApp() {
  const bridge = useDoormakerBridge();
  const initialProps = bridge.getInitialProps<SheetInitialProps>();
  const initialFocusId =
    typeof initialProps?.focusCharacterId === 'string' ? initialProps.focusCharacterId.trim() : '';

  const [context, setContext] = useState<WindowContextResult | null>(null);
  const [selectedCharacterId, setSelectedCharacterId] = useState('');
  const [activeCard, setActiveCard] = useState<ActiveCard | null>(null);
  const [audienceMode, setAudienceMode] = useState<AudienceMode>('room');
  const [selectedWhisperMemberIds, setSelectedWhisperMemberIds] = useState<string[]>([]);
  const [bpValue, setBpValue] = useState('0');
  const [bonusText, setBonusText] = useState('0');
  const [scCustom, setScCustom] = useState('1/1d4');
  const [skillFilter, setSkillFilter] = useState('');
  const [stInput, setStInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState('正在连接窗口桥…');

  const unmountedRef = useRef(false);
  const contextRef = useRef<WindowContextResult | null>(null);
  const selectedIdRef = useRef('');
  const pendingFocusRef = useRef<string | null>(initialFocusId || null);
  const lastInitialFocusRef = useRef(initialFocusId);
  const initializedRef = useRef(false);
  const submittingRef = useRef(false);
  const loadSeqRef = useRef(0);

  contextRef.current = context;
  selectedIdRef.current = selectedCharacterId;

  const characters = useMemo(
    () => (context?.view?.characters ?? []).filter((c) => c.ruleId === 'coc7'),
    [context],
  );

  const roomMembers = useMemo(() => extractRoomMembers(context), [context]);
  const viewerUserId = useMemo(() => getViewerUserId(context), [context]);

  const characterOptions = useMemo<SelectOption[]>(
    () =>
      characters.map((c) => ({
        value: c.roomCharacterId,
        label: `${c.presentation?.name ?? c.roomCharacterId}${c.canAct ? ' [可控]' : ''} · rev ${c.revision}`,
      })),
    [characters],
  );

  const loadCharacterById = useCallback(
    async (
      roomCharacterId: string,
      ctxOverride?: WindowContextResult | null,
    ): Promise<ActiveCard | null> => {
      const seq = ++loadSeqRef.current;
      const ctx = ctxOverride !== undefined ? ctxOverride : contextRef.current;
      if (!roomCharacterId || !ctx) {
        if (!unmountedRef.current && seq === loadSeqRef.current) {
          setActiveCard(null);
        }
        return null;
      }

      const listItem = (ctx.view?.characters ?? []).find(
        (c) => c.roomCharacterId === roomCharacterId,
      );
      if (!listItem) {
        if (!unmountedRef.current && seq === loadSeqRef.current) {
          setActiveCard(null);
        }
        return null;
      }

      const queried = await bridge.call<QueriedCharacterResult>('query', {
        name: 'coc7.character',
        input: { roomCharacterId },
      });

      if (unmountedRef.current || seq !== loadSeqRef.current) {
        return null;
      }

      const nextCard: ActiveCard = {
        ...listItem,
        revision: queried?.revision ?? listItem.revision,
        data: queried?.data ?? {},
        derived: {
          db: queried?.derived?.db ?? '0',
          build: queried?.derived?.build ?? 0,
        },
      };
      setActiveCard(nextCard);
      return nextCard;
    },
    [bridge],
  );

  const refresh = useCallback(
    async (preferredCharacterId?: string): Promise<ActiveCard | null> => {
      const nextContext = await bridge.call<WindowContextResult>('context');
      if (unmountedRef.current) return null;

      contextRef.current = nextContext;
      setContext(nextContext);

      const cards = (nextContext?.view?.characters ?? []).filter((c) => c.ruleId === 'coc7');
      const members = extractRoomMembers(nextContext);
      const validMemberIds = new Set(members.map((m) => m.id));
      setSelectedWhisperMemberIds((prev) => prev.filter((id) => validMemberIds.has(id)));

      const requested =
        typeof preferredCharacterId === 'string' && preferredCharacterId.trim()
          ? preferredCharacterId.trim()
          : pendingFocusRef.current;
      const prevSelected = selectedIdRef.current;

      let nextSelected = '';
      if (requested && cards.some((c) => c.roomCharacterId === requested)) {
        nextSelected = requested;
      } else if (prevSelected && cards.some((c) => c.roomCharacterId === prevSelected)) {
        nextSelected = prevSelected;
      } else {
        const mine = cards.find((c) => c.canAct);
        nextSelected = mine ? mine.roomCharacterId : (cards[0]?.roomCharacterId ?? '');
      }

      pendingFocusRef.current = null;
      selectedIdRef.current = nextSelected;
      setSelectedCharacterId(nextSelected);

      return loadCharacterById(nextSelected, nextContext);
    },
    [bridge, loadCharacterById],
  );

  const focusCharacter = useCallback(
    async (roomCharacterId: string) => {
      const targetId = roomCharacterId.trim();
      if (!targetId) return;
      pendingFocusRef.current = targetId;

      const existingCards = (contextRef.current?.view?.characters ?? []).filter(
        (c) => c.ruleId === 'coc7',
      );
      let loaded: ActiveCard | null;
      if (existingCards.some((c) => c.roomCharacterId === targetId)) {
        pendingFocusRef.current = null;
        selectedIdRef.current = targetId;
        setSelectedCharacterId(targetId);
        loaded = await loadCharacterById(targetId);
      } else {
        loaded = await refresh(targetId);
      }

      if (!unmountedRef.current && loaded && loaded.roomCharacterId === targetId) {
        const name = loaded.presentation?.name;
        if (name) {
          setStatusMessage(`已切换至调查员：${name}`);
        }
      }
    },
    [loadCharacterById, refresh],
  );

  useEffect(() => {
    unmountedRef.current = false;

    const unsubChanged = bridge.subscribe('changed', () => {
      void refresh().catch((err) => {
        if (!unmountedRef.current) setStatusMessage(friendlyError(err));
      });
    });

    const unsubFocus = bridge.subscribe('focusCharacter', (payload) => {
      const targetId = extractFocusCharacterId(payload);
      if (targetId) {
        void focusCharacter(targetId).catch((err) => {
          if (!unmountedRef.current) setStatusMessage(friendlyError(err));
        });
      }
    });

    void (async () => {
      try {
        const loaded = await refresh();
        if (unmountedRef.current) return;
        await bridge.call('subscribe');
        if (unmountedRef.current) return;
        initializedRef.current = true;
        const name = loaded?.presentation?.name;
        setStatusMessage(name ? `调查员角色卡已就绪 · ${name}` : '调查员角色卡已就绪');
      } catch (err) {
        if (!unmountedRef.current) {
          setStatusMessage(`初始化失败：${friendlyError(err)}`);
        }
      }
    })();

    return () => {
      unmountedRef.current = true;
      unsubChanged();
      unsubFocus();
    };
  }, [bridge, focusCharacter, refresh]);

  useEffect(() => {
    if (!initialFocusId || initialFocusId === lastInitialFocusRef.current) return;
    lastInitialFocusRef.current = initialFocusId;
    if (initializedRef.current) {
      void focusCharacter(initialFocusId).catch((err) => {
        if (!unmountedRef.current) setStatusMessage(friendlyError(err));
      });
    } else {
      pendingFocusRef.current = initialFocusId;
    }
  }, [focusCharacter, initialFocusId]);

  const currentAudience = useCallback((): Record<string, unknown> => {
    if (audienceMode === 'room') {
      return { kind: 'room' };
    }
    if (audienceMode === 'kp') {
      return { kind: 'kp' };
    }
    if (audienceMode === 'self_and_kp') {
      if (viewerUserId) {
        return { kind: 'members', memberIds: [viewerUserId] };
      }
      return { kind: 'kp' };
    }
    if (audienceMode === 'members') {
      if (selectedWhisperMemberIds.length === 0) {
        throw new Error('请至少勾选一位私语接收成员');
      }
      return { kind: 'members', memberIds: [...selectedWhisperMemberIds] };
    }
    return { kind: 'room' };
  }, [audienceMode, selectedWhisperMemberIds, viewerUserId]);

  const invokeAction = useCallback(
    async (targetAction: string, structuredInput: Record<string, unknown>): Promise<boolean> => {
      if (submittingRef.current) return false;
      const audience = currentAudience();
      submittingRef.current = true;
      setSubmitting(true);
      try {
        const receipt = await bridge.call<InvokeReceipt>('invoke', {
          clientOperationId: makeOperationId(),
          targetAction,
          structuredInput,
          audience,
        });
        const actionText = ACTION_LABELS[targetAction] ?? '规则动作';
        const statusText =
          (receipt?.status && RECEIPT_STATUS_LABELS[receipt.status]) || '已受理';
        if (!unmountedRef.current) {
          setStatusMessage(`已提交${actionText} · ${statusText}`);
        }
        return true;
      } catch (err) {
        if (err instanceof Error && err.message.includes('revision_conflict')) {
          void refresh().catch(() => {});
        }
        throw err;
      } finally {
        submittingRef.current = false;
        if (!unmountedRef.current) {
          setSubmitting(false);
        }
      }
    },
    [bridge, currentAudience, refresh],
  );

  const handleSelectCharacter = useCallback(
    (nextId: string) => {
      pendingFocusRef.current = null;
      selectedIdRef.current = nextId;
      setSelectedCharacterId(nextId);
      void loadCharacterById(nextId).catch((err) => {
        if (!unmountedRef.current) setStatusMessage(friendlyError(err));
      });
    },
    [loadCharacterById],
  );

  const handleAudienceChange = useCallback((nextValue: string) => {
    if (
      nextValue === 'room' ||
      nextValue === 'self_and_kp' ||
      nextValue === 'kp' ||
      nextValue === 'members'
    ) {
      setAudienceMode(nextValue);
    }
  }, []);

  const toggleWhisperMember = useCallback((memberId: string, checked: boolean) => {
    setSelectedWhisperMemberIds((prev) => {
      if (checked) {
        return prev.includes(memberId) ? prev : [...prev, memberId];
      }
      return prev.filter((id) => id !== memberId);
    });
  }, []);

  const triggerCheck = useCallback(
    async (skill: string) => {
      if (!activeCard || !activeCard.canAct || submittingRef.current) return;
      try {
        const bp = Number(bpValue) || 0;
        const bonus = Number(bonusText) || 0;
        const structuredInput: Record<string, unknown> = {
          roomCharacterId: activeCard.roomCharacterId,
          skill,
        };
        if (bp) structuredInput.bp = bp;
        if (bonus) structuredInput.bonus = bonus;
        await invokeAction('coc7.check', structuredInput);
      } catch (err) {
        if (!unmountedRef.current) {
          setStatusMessage(`检定失败：${friendlyError(err)}`);
        }
      }
    },
    [activeCard, bonusText, bpValue, invokeAction],
  );

  const triggerDelta = useCallback(
    async (field: 'hp' | 'mp' | 'san', delta: number) => {
      if (!activeCard || !activeCard.canAct || submittingRef.current) return;
      try {
        await invokeAction('coc7.st', {
          roomCharacterId: activeCard.roomCharacterId,
          expectedRevision: activeCard.revision,
          changes: { [field]: { op: 'add', value: delta } },
        });
      } catch (err) {
        if (!unmountedRef.current) {
          setStatusMessage(`更新状态失败：${friendlyError(err)}`);
        }
      }
    },
    [activeCard, invokeAction],
  );

  const triggerSanCheck = useCallback(
    async (exprPair: string) => {
      if (!activeCard || !activeCard.canAct || submittingRef.current) return;
      const parts = exprPair.trim().split('/');
      if (parts.length !== 2 || !parts[0]?.trim() || !parts[1]?.trim()) {
        setStatusMessage('SC 格式需为 成功损失/失败损失，例如 1/1d6');
        return;
      }
      try {
        await invokeAction('coc7.sanCheck', {
          roomCharacterId: activeCard.roomCharacterId,
          expectedRevision: activeCard.revision,
          successLoss: parts[0].trim(),
          failLoss: parts[1].trim(),
        });
      } catch (err) {
        if (!unmountedRef.current) {
          setStatusMessage(`理智检定失败：${friendlyError(err)}`);
        }
      }
    },
    [activeCard, invokeAction],
  );

  const triggerGrowth = useCallback(
    async (skill: string) => {
      if (!activeCard || !activeCard.canAct || submittingRef.current) return;
      try {
        await invokeAction('coc7.growth', {
          roomCharacterId: activeCard.roomCharacterId,
          expectedRevision: activeCard.revision,
          skill,
        });
      } catch (err) {
        if (!unmountedRef.current) {
          setStatusMessage(`成长检定失败：${friendlyError(err)}`);
        }
      }
    },
    [activeCard, invokeAction],
  );

  const triggerMadness = useCallback(
    async (kind: 'temporary' | 'summary') => {
      if (submittingRef.current) return;
      try {
        await invokeAction('coc7.madness', { kind });
      } catch (err) {
        if (!unmountedRef.current) {
          setStatusMessage(`抽取疯狂症状失败：${friendlyError(err)}`);
        }
      }
    },
    [invokeAction],
  );

  const handleStSubmit = useCallback(
    async (rawInput: string) => {
      if (!activeCard || !activeCard.canAct || submittingRef.current) return;
      const raw = rawInput.replace(/^[.。]st\s*/i, '').replace(/\s+/g, '');
      const changes: Record<string, StChangeEntry> = {};
      const re = /([^\d+-]+)([+-]?)(\d+)/g;
      let match: RegExpExecArray | null;
      let count = 0;
      while ((match = re.exec(raw)) !== null) {
        const key = (match[1] ?? '').trim();
        const sign = match[2] ?? '';
        const val = parseInt(match[3] ?? '', 10);
        if (!key || Number.isNaN(val)) continue;
        count++;
        const normKey = /^[a-zA-Z]+$/.test(key) ? key.toLowerCase() : key;
        const next: StChangeEntry =
          sign === '+'
            ? { op: 'add', value: val }
            : sign === '-'
              ? { op: 'add', value: -val }
              : { op: 'set', value: val };
        changes[normKey] = mergeStChange(changes[normKey], next);
      }
      if (!count) {
        setStatusMessage('请输入有效属性对，如 侦查75 或 hp-2');
        return;
      }
      if (Object.keys(changes).length > 32) {
        setStatusMessage('单次最多修改 32 项属性');
        return;
      }
      try {
        const ok = await invokeAction('coc7.st', {
          roomCharacterId: activeCard.roomCharacterId,
          expectedRevision: activeCard.revision,
          changes,
        });
        if (ok && !unmountedRef.current) {
          setStInput('');
        }
      } catch (err) {
        if (!unmountedRef.current) {
          setStatusMessage(`录卡修改失败：${friendlyError(err)}`);
        }
      }
    },
    [activeCard, invokeAction],
  );

  const handleClose = useCallback(() => {
    void bridge.call('close').catch(() => {});
  }, [bridge]);

  const canActNow = Boolean(activeCard?.canAct) && !submitting;

  const revLabel = activeCard
    ? `rev ${activeCard.revision}${activeCard.canAct ? ' · 可控' : ' · 只读'}`
    : 'rev -';

  const charMeta = useMemo(() => {
    const basic = activeCard?.data?.basic ?? {};
    const parts: string[] = [];
    if (basic.occupation) parts.push(basic.occupation);
    if (basic.age) parts.push(`${basic.age}岁`);
    if (basic.homeland) parts.push(basic.homeland);
    return parts.join(' · ') || '调查员档案';
  }, [activeCard]);

  const filteredSkills = useMemo(() => {
    const skills = activeCard?.data?.skills;
    if (!skills) return [];
    const query = skillFilter.trim().toLowerCase();
    return Object.entries(skills)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .filter(([name]) => !query || name.toLowerCase().includes(query));
  }, [activeCard, skillFilter]);

  const statusData = activeCard?.data?.status ?? {};
  const hp = statusData.hp ?? 0;
  const maxHp = statusData.maxHp ?? 0;
  const mp = statusData.mp ?? 0;
  const maxMp = statusData.maxMp ?? 0;
  const san = statusData.san ?? 0;
  const maxSan = statusData.maxSan ?? 0;
  const statsData = activeCard?.data?.stats ?? {};

  return (
    <Stack gap="sm" className="w-full p-3">
      <Panel padding="sm">
        <Row justify="between" align="center" gap="sm" wrap>
          <Row gap="sm" align="center" wrap className="min-w-0 flex-1">
            <Badge label="CoC 7th" tone="accent" dot={false} />
            <Select
              ariaLabel="选择房间调查员"
              placeholder="暂无调查员"
              value={selectedCharacterId}
              options={characterOptions}
              disabled={characters.length === 0}
              onChange={handleSelectCharacter}
            />
            <Text variant="caption" tone="muted">
              {revLabel}
            </Text>
          </Row>
          <Button label="关闭" variant="ghost" size="sm" onClick={handleClose} />
        </Row>
      </Panel>

      <Panel padding="sm">
        <Stack gap="sm">
          <Row gap="sm" align="center" wrap>
            <Row gap="xs" align="center">
              <Text variant="caption" tone="muted">
                帷幕
              </Text>
              <Select
                ariaLabel="帷幕"
                value={audienceMode}
                options={AUDIENCE_OPTIONS}
                onChange={handleAudienceChange}
              />
            </Row>
            <Row gap="xs" align="center">
              <Text variant="caption" tone="muted">
                奖惩骰
              </Text>
              <Select
                ariaLabel="奖惩骰"
                value={bpValue}
                options={BP_OPTIONS}
                onChange={setBpValue}
              />
            </Row>
            <Row gap="xs" align="center">
              <Text variant="caption" tone="muted">
                修正
              </Text>
              <Input
                ariaLabel="检定修正"
                type="number"
                step={5}
                value={bonusText}
                onChange={setBonusText}
              />
            </Row>
          </Row>

          {audienceMode === 'members' ? (
            <>
              <Divider />
              <Row gap="sm" align="center" wrap>
                <Text variant="caption" tone="muted">
                  私语成员
                </Text>
                {roomMembers.length === 0 ? (
                  <Text variant="caption" tone="muted">
                    当前房间暂无可选成员
                  </Text>
                ) : (
                  roomMembers.map((member) => {
                    const tags: string[] = [];
                    if (member.isOwner) tags.push('KP');
                    if (viewerUserId && member.id === viewerUserId) tags.push('我');
                    const label = tags.length > 0 ? `${member.label} · ${tags.join('/')}` : member.label;
                    return (
                      <Checkbox
                        key={member.id}
                        checked={selectedWhisperMemberIds.includes(member.id)}
                        label={label}
                        onChange={(checked) => toggleWhisperMember(member.id, checked)}
                      />
                    );
                  })
                )}
              </Row>
            </>
          ) : null}
        </Stack>
      </Panel>

      {!activeCard ? (
        <Panel padding="md">
          <Text variant="body" tone="muted">
            当前房间尚未导入 CoC 7th 调查员角色副本。请先在角色面板导入角色。
          </Text>
        </Panel>
      ) : (
        <Stack gap="sm">
          <Panel padding="md">
            <Stack gap="md">
              <Row justify="between" align="start" gap="sm" wrap>
                <Stack gap="xs" className="min-w-0 flex-1">
                  <Text variant="title" weight="semibold" truncate>
                    {activeCard.presentation?.name ?? activeCard.roomCharacterId}
                  </Text>
                  <Text variant="caption" tone="muted">
                    {charMeta}
                  </Text>
                </Stack>
                <Row gap="xs" align="center" className="shrink-0">
                  <Badge label={`DB ${activeCard.derived.db}`} tone="accent" dot={false} />
                  <Badge label={`体格 ${activeCard.derived.build}`} tone="neutral" dot={false} />
                </Row>
              </Row>

              <Grid columns={3} gap="sm">
                <Box className="flex flex-col gap-2 rounded-control border border-border-subtle p-2">
                  <Meter label="HP 生命" value={hp} max={maxHp} tone="danger" />
                  <Row gap="xs">
                    <Button
                      label="-1"
                      variant="secondary"
                      size="sm"
                      disabled={!canActNow}
                      onClick={() => void triggerDelta('hp', -1)}
                      className="flex-1"
                    />
                    <Button
                      label="+1"
                      variant="secondary"
                      size="sm"
                      disabled={!canActNow}
                      onClick={() => void triggerDelta('hp', 1)}
                      className="flex-1"
                    />
                  </Row>
                </Box>

                <Box className="flex flex-col gap-2 rounded-control border border-border-subtle p-2">
                  <Meter label="MP 魔法" value={mp} max={maxMp} tone="accent" />
                  <Row gap="xs">
                    <Button
                      label="-1"
                      variant="secondary"
                      size="sm"
                      disabled={!canActNow}
                      onClick={() => void triggerDelta('mp', -1)}
                      className="flex-1"
                    />
                    <Button
                      label="+1"
                      variant="secondary"
                      size="sm"
                      disabled={!canActNow}
                      onClick={() => void triggerDelta('mp', 1)}
                      className="flex-1"
                    />
                  </Row>
                </Box>

                <Box className="flex flex-col gap-2 rounded-control border border-border-subtle p-2">
                  <Meter label="SAN 理智" value={san} max={maxSan} tone="warning" />
                  <Row gap="xs">
                    <Button
                      label="-1"
                      variant="secondary"
                      size="sm"
                      disabled={!canActNow}
                      onClick={() => void triggerDelta('san', -1)}
                      className="flex-1"
                    />
                    <Button
                      label="+1"
                      variant="secondary"
                      size="sm"
                      disabled={!canActNow}
                      onClick={() => void triggerDelta('san', 1)}
                      className="flex-1"
                    />
                  </Row>
                </Box>
              </Grid>
            </Stack>
          </Panel>

          <Panel padding="md">
            <Section title="理智检定" meta="公开模式自动扣减 SAN" gap="sm">
              <Row gap="sm" align="center" wrap>
                <Button
                  label="SC 0/1"
                  variant="secondary"
                  size="sm"
                  disabled={!canActNow}
                  onClick={() => void triggerSanCheck('0/1')}
                />
                <Button
                  label="SC 0/1d3"
                  variant="secondary"
                  size="sm"
                  disabled={!canActNow}
                  onClick={() => void triggerSanCheck('0/1d3')}
                />
                <Button
                  label="SC 1/1d6"
                  variant="secondary"
                  size="sm"
                  disabled={!canActNow}
                  onClick={() => void triggerSanCheck('1/1d6')}
                />
                <Input
                  ariaLabel="理智损失表达式"
                  value={scCustom}
                  placeholder="成功/失败 如 1/1d6"
                  disabled={!canActNow}
                  onChange={setScCustom}
                  onSubmit={(val) => void triggerSanCheck(val)}
                  className="min-w-0 flex-1"
                />
                <Button
                  label="检定"
                  variant="primary"
                  size="sm"
                  disabled={!canActNow}
                  onClick={() => void triggerSanCheck(scCustom)}
                />
              </Row>

              <Divider />

              <Row gap="sm" align="center" wrap>
                <Text variant="caption" tone="muted">
                  疯狂症状
                </Text>
                <Button
                  label="即时疯狂 .ti"
                  variant="secondary"
                  size="sm"
                  disabled={submitting}
                  onClick={() => void triggerMadness('temporary')}
                />
                <Button
                  label="总结疯狂 .li"
                  variant="secondary"
                  size="sm"
                  disabled={submitting}
                  onClick={() => void triggerMadness('summary')}
                />
              </Row>
            </Section>
          </Panel>

          <Panel padding="md">
            <Section title="核心属性" gap="sm">
              <Grid columns={3} gap="sm">
                {STAT_LIST.map(([key, title]) => (
                  <Button
                    key={key}
                    variant="secondary"
                    size="sm"
                    disabled={!canActNow}
                    onClick={() => void triggerCheck(key)}
                    className="w-full"
                  >
                    <Row justify="between" align="center" className="w-full">
                      <Text variant="caption" tone="muted">
                        {title}
                      </Text>
                      <Text variant="body" tone="accent" weight="semibold">
                        {String(statsData[key] ?? 0)}
                      </Text>
                    </Row>
                  </Button>
                ))}
              </Grid>
            </Section>
          </Panel>

          <Panel padding="md">
            <Stack gap="sm">
              <Row justify="between" align="center" gap="sm" wrap>
                <Text variant="heading" weight="semibold">
                  调查员技能
                </Text>
                <Input
                  ariaLabel="筛选技能"
                  type="search"
                  value={skillFilter}
                  placeholder="筛选技能"
                  onChange={setSkillFilter}
                />
              </Row>

              {filteredSkills.length === 0 ? (
                <Text variant="caption" tone="muted">
                  暂无匹配技能，可在下方输入 .st 添加
                </Text>
              ) : (
                <Grid minColumnWidth={172} gap="sm">
                  {filteredSkills.map(([name, val]) => (
                    <Row key={name} gap="xs" align="stretch" className="min-w-0">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={!canActNow}
                        onClick={() => void triggerCheck(name)}
                        className="min-w-0 flex-1"
                      >
                        <Row justify="between" align="center" gap="xs" className="w-full min-w-0">
                          <Text variant="caption" truncate>
                            {name}
                          </Text>
                          <Text variant="caption" weight="semibold" className="shrink-0">
                            {String(val)}
                          </Text>
                        </Row>
                      </Button>
                      <Button
                        label=".en"
                        variant="ghost"
                        size="sm"
                        disabled={!canActNow}
                        onClick={() => void triggerGrowth(name)}
                        className="shrink-0"
                      />
                    </Row>
                  ))}
                </Grid>
              )}

              <Divider />

              <Row gap="sm" align="center">
                <Input
                  ariaLabel="快捷录卡指令"
                  value={stInput}
                  placeholder="侦查75 图书馆+5 hp-2"
                  disabled={!canActNow}
                  onChange={setStInput}
                  onSubmit={(val) => void handleStSubmit(val)}
                  className="min-w-0 flex-1"
                />
                <Button
                  label="应用 (.st)"
                  variant="secondary"
                  size="sm"
                  disabled={!canActNow}
                  onClick={() => void handleStSubmit(stInput)}
                  className="shrink-0"
                />
              </Row>
            </Stack>
          </Panel>
        </Stack>
      )}

      <Panel padding="sm">
        <Text variant="caption" tone="muted">
          {statusMessage}
        </Text>
      </Panel>
    </Stack>
  );
}
