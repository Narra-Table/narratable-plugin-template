import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Badge,
  Box,
  Button,
  Divider,
  Grid,
  Input,
  Row,
  Section,
  Select,
  Stack,
  Tabs,
  Text,
  Textarea,
  useDoormakerBridge,
  type SelectOption,
  type TabOption,
} from 'doormaker';
import {
  COC7_BASIC_FIELDS,
  COC7_COMMON_SKILLS,
  COC7_RULE_OPTIONS,
  COC7_STAT_META,
  clampCoc7Int,
  computeCoc7Derived,
  deriveCoc7Status,
  exportCoc7ToSt,
  formatRuleDataJson,
  normalizeCoc7Data,
  parseCoc7St,
  parseRuleDataJson,
  rollCoc7Stats,
  serializeCoc7Data,
  validateCoc7Data,
  type Coc7CharacterData,
  type Coc7StatKey,
  type Coc7StatusKey,
} from './coc7Sheet';

export type Coc7EditorTab = 'visual' | 'st' | 'json';

interface CharacterEditorInitialProps {
  initialData?: unknown;
  disabled?: boolean;
}

const RULE_SELECT_OPTIONS: SelectOption[] = COC7_RULE_OPTIONS.map((opt) => ({
  value: String(opt.value),
  label: opt.label,
}));

function parseNumericInput(raw: string): number {
  if (!raw.trim()) return 0;
  const parsed = Number.parseInt(raw, 10);
  return Number.isNaN(parsed) ? 0 : clampCoc7Int(parsed);
}

export function CharacterEditorApp() {
  const bridge = useDoormakerBridge();
  const initialProps = bridge.getInitialProps<CharacterEditorInitialProps>();

  const [activeTab, setActiveTab] = useState<Coc7EditorTab>('visual');
  const [data, setData] = useState<Coc7CharacterData>(() =>
    normalizeCoc7Data(initialProps?.initialData),
  );
  const [jsonText, setJsonText] = useState<string>(() =>
    formatRuleDataJson(serializeCoc7Data(normalizeCoc7Data(initialProps?.initialData))),
  );
  const [jsonDirty, setJsonDirty] = useState(false);
  const [disabled, setDisabled] = useState<boolean>(() => Boolean(initialProps?.disabled));
  const [tabError, setTabError] = useState<string | null>(null);
  const [stText, setStText] = useState('');
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const [newSkillName, setNewSkillName] = useState('');
  const [newSkillValue, setNewSkillValue] = useState('50');
  const [skillError, setSkillError] = useState<string | null>(null);

  const hasUserEditedRef = useRef(false);
  const lastInitialDataRef = useRef<unknown>(initialProps?.initialData);
  const lastInitialDisabledRef = useRef<boolean | undefined>(initialProps?.disabled);
  const lastEmittedSignatureRef = useRef<string>('');

  // Sync late-arriving host init initialProps without overwriting user edits
  useEffect(() => {
    if (
      initialProps?.disabled !== undefined &&
      initialProps.disabled !== lastInitialDisabledRef.current
    ) {
      lastInitialDisabledRef.current = initialProps.disabled;
      setDisabled(Boolean(initialProps.disabled));
    }

    if (
      !hasUserEditedRef.current &&
      initialProps?.initialData !== undefined &&
      initialProps.initialData !== lastInitialDataRef.current
    ) {
      lastInitialDataRef.current = initialProps.initialData;
      const normalized = normalizeCoc7Data(initialProps.initialData);
      setData(normalized);
      setJsonText(formatRuleDataJson(serializeCoc7Data(normalized)));
      setJsonDirty(false);
      setTabError(null);
    }
  }, [initialProps]);

  // Subscribe to host setDisabled push events
  useEffect(() => {
    return bridge.subscribe('setDisabled', (payload) => {
      if (typeof payload === 'boolean') {
        setDisabled(payload);
      } else if (payload && typeof payload === 'object' && 'disabled' in payload) {
        setDisabled(Boolean((payload as { disabled?: unknown }).disabled));
      }
    });
  }, [bridge]);

  const jsonValidation = useMemo(() => {
    if (activeTab !== 'json') return null;
    const parsed = parseRuleDataJson(jsonText);
    if (!parsed.ok) {
      return { valid: false, errors: [parsed.error], value: null as Record<string, unknown> | null };
    }
    const checked = validateCoc7Data(parsed.value);
    return {
      valid: checked.valid,
      errors: checked.errors,
      value: parsed.value,
    };
  }, [activeTab, jsonText]);

  const changePayload = useMemo(() => {
    if (activeTab === 'json' && jsonDirty) {
      const parsed = parseRuleDataJson(jsonText);
      if (!parsed.ok) {
        return {
          data: serializeCoc7Data(data) as unknown as Record<string, unknown>,
          valid: false,
          errors: [parsed.error],
        };
      }
      const checked = validateCoc7Data(parsed.value);
      return {
        data: parsed.value,
        valid: checked.valid,
        errors: checked.errors,
      };
    }

    const serialized = serializeCoc7Data(data);
    const checked = validateCoc7Data(serialized);
    return {
      data: serialized as unknown as Record<string, unknown>,
      valid: checked.valid,
      errors: checked.errors,
    };
  }, [activeTab, data, jsonDirty, jsonText]);

  // Notify host whenever data or validation state changes (including initial sync)
  useEffect(() => {
    const signature = JSON.stringify(changePayload);
    if (signature === lastEmittedSignatureRef.current) return;
    lastEmittedSignatureRef.current = signature;
    void bridge.call('characterEditor.change', changePayload).catch(() => {});
  }, [bridge, changePayload]);

  const commitData = useCallback((next: Coc7CharacterData) => {
    hasUserEditedRef.current = true;
    setData(next);
    setJsonText(formatRuleDataJson(serializeCoc7Data(next)));
    setJsonDirty(false);
    setTabError(null);
  }, []);

  const handleTabChange = useCallback(
    (rawTab: string) => {
      if (rawTab !== 'visual' && rawTab !== 'st' && rawTab !== 'json') return;
      if (rawTab === activeTab) return;

      if (activeTab === 'json' && jsonDirty) {
        const parsed = parseRuleDataJson(jsonText);
        if (!parsed.ok) {
          setTabError(parsed.error);
          return;
        }
        const checked = validateCoc7Data(parsed.value);
        if (!checked.valid) {
          setTabError(`CoC7 数据校验未通过：${checked.errors[0]}`);
          return;
        }
        const normalized = normalizeCoc7Data(parsed.value);
        setData(normalized);
        setJsonText(formatRuleDataJson(serializeCoc7Data(normalized)));
        setJsonDirty(false);
        setTabError(null);
      } else if (rawTab === 'json') {
        setJsonText(formatRuleDataJson(serializeCoc7Data(data)));
        setJsonDirty(false);
        setTabError(null);
      } else {
        setTabError(null);
      }

      setActiveTab(rawTab);
    },
    [activeTab, data, jsonDirty, jsonText],
  );

  const tabOptions = useMemo<readonly TabOption[]>(
    () => [
      { value: 'visual', label: '可视化车卡', disabled },
      { value: 'st', label: '.st 一键导入', disabled },
      { value: 'json', label: '高级 JSON', disabled },
    ],
    [disabled],
  );

  const cthulhuMythos = data.skills['克苏鲁神话'] ?? 0;
  const derived = useMemo(
    () => computeCoc7Derived(data.stats, cthulhuMythos),
    [data.stats, cthulhuMythos],
  );

  const statSumWithoutLuck =
    data.stats.str +
    data.stats.con +
    data.stats.siz +
    data.stats.dex +
    data.stats.app +
    data.stats.int +
    data.stats.pow +
    data.stats.edu;
  const statSumWithLuck = statSumWithoutLuck + data.stats.luck;

  const skillEntries = useMemo(
    () => Object.entries(data.skills).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    [data.skills],
  );

  const stPreview = useMemo(() => {
    if (!stText.trim()) return null;
    return parseCoc7St(stText, data);
  }, [stText, data]);

  const stPreviewDerived = useMemo(() => {
    if (!stPreview) return null;
    return computeCoc7Derived(stPreview.data.stats, stPreview.data.skills['克苏鲁神话'] ?? 0);
  }, [stPreview]);

  const selectedRule =
    COC7_RULE_OPTIONS.find((opt) => opt.value === (data.cocRule ?? 2)) ?? COC7_RULE_OPTIONS[2];

  const updateBasic = (key: string, value: string) => {
    commitData({
      ...data,
      basic: {
        ...(data.basic ?? {}),
        [key]: value.slice(0, 500),
      },
    });
  };

  const updateStat = (key: Coc7StatKey, value: number) => {
    commitData({
      ...data,
      stats: {
        ...data.stats,
        [key]: clampCoc7Int(value),
      },
    });
  };

  const updateStatus = (key: Coc7StatusKey, value: number) => {
    commitData({
      ...data,
      status: {
        ...data.status,
        [key]: clampCoc7Int(value),
      },
    });
  };

  const handleRollAllStats = () => {
    const rolled = rollCoc7Stats();
    const nextStatus = deriveCoc7Status(rolled, data.skills['克苏鲁神话'] ?? 0);
    commitData({
      ...data,
      stats: rolled,
      status: nextStatus,
    });
    setImportNotice('已随机生成核心属性并同步衍生状态。');
  };

  const handleRecalculateDerived = () => {
    commitData({
      ...data,
      status: deriveCoc7Status(data.stats, data.skills['克苏鲁神话'] ?? 0),
    });
    setImportNotice('已重新计算 HP / MP / SAN。');
  };

  const handleAddQuickSkill = (name: string, base: number) => {
    if (Object.prototype.hasOwnProperty.call(data.skills, name)) return;
    if (Object.keys(data.skills).length >= 128) {
      setSkillError('技能数量已达上限（128 项）');
      return;
    }
    setSkillError(null);
    commitData({
      ...data,
      skills: {
        ...data.skills,
        [name]: clampCoc7Int(base),
      },
    });
  };

  const handleAddCustomSkill = () => {
    const cleanName = newSkillName.trim();
    if (!cleanName) {
      setSkillError('请输入技能名称');
      return;
    }
    if (cleanName.length > 64) {
      setSkillError('技能名称长度不能超过 64 字符');
      return;
    }
    if (
      !Object.prototype.hasOwnProperty.call(data.skills, cleanName) &&
      Object.keys(data.skills).length >= 128
    ) {
      setSkillError('技能数量已达上限（128 项）');
      return;
    }
    setSkillError(null);
    commitData({
      ...data,
      skills: {
        ...data.skills,
        [cleanName]: parseNumericInput(newSkillValue),
      },
    });
    setNewSkillName('');
    setNewSkillValue('50');
  };

  const handleUpdateSkillValue = (name: string, value: number) => {
    commitData({
      ...data,
      skills: {
        ...data.skills,
        [name]: clampCoc7Int(value),
      },
    });
  };

  const handleRemoveSkill = (name: string) => {
    const nextSkills = { ...data.skills };
    delete nextSkills[name];
    commitData({
      ...data,
      skills: nextSkills,
    });
  };

  const handleApplySt = () => {
    if (!stPreview || stPreview.totalMatched === 0) return;
    commitData(stPreview.data);
    setImportNotice(
      `已导入 ${stPreview.matchedStats.length} 项属性、${stPreview.matchedStatus.length} 项状态、${stPreview.matchedSkills.length} 项技能。`,
    );
    setActiveTab('visual');
  };

  const handleJsonChange = (nextText: string) => {
    hasUserEditedRef.current = true;
    setJsonText(nextText);
    setJsonDirty(true);
    setTabError(null);
  };

  return (
    <Stack gap="md" className="w-full">
      <Stack gap="xs">
        <Tabs value={activeTab} options={tabOptions} onChange={handleTabChange} />
        {tabError ? (
          <Text variant="caption" tone="danger">
            {tabError}
          </Text>
        ) : null}
        <Divider />
      </Stack>

      {activeTab === 'visual' ? (
        <Stack gap="md">
          {importNotice ? (
            <Box className="rounded-control border border-border-subtle bg-surface-muted px-3 py-2">
              <Row justify="between" align="center" gap="sm">
                <Text variant="caption" tone="success">
                  {importNotice}
                </Text>
                <Button
                  label="关闭"
                  variant="ghost"
                  size="sm"
                  onClick={() => setImportNotice(null)}
                />
              </Row>
            </Box>
          ) : null}

          <Section title="基础信息" gap="sm">
            <Grid minColumnWidth={160} gap="sm">
              {COC7_BASIC_FIELDS.map((field) => (
                <Stack key={field.key} gap="xs">
                  <Text variant="caption" tone="muted" weight="medium">
                    {field.label}
                  </Text>
                  <Input
                    ariaLabel={field.label}
                    value={data.basic?.[field.key] ?? ''}
                    placeholder={field.placeholder}
                    disabled={disabled}
                    onChange={(value) => updateBasic(field.key, value)}
                  />
                </Stack>
              ))}
            </Grid>
          </Section>

          <Divider />

          <Stack gap="sm">
            <Row justify="between" align="center" gap="sm" wrap>
              <Row gap="sm" align="center" wrap>
                <Text variant="heading" weight="semibold">
                  核心属性
                </Text>
                <Badge
                  label={`不含幸运 ${statSumWithoutLuck} · 含幸运 ${statSumWithLuck}`}
                  tone="neutral"
                  dot={false}
                />
              </Row>
              <Button
                label="随机属性"
                variant="secondary"
                size="sm"
                disabled={disabled}
                onClick={handleRollAllStats}
              />
            </Row>

            <Grid columns={3} gap="sm">
              {COC7_STAT_META.map((stat) => (
                <Box
                  key={stat.key}
                  className="flex flex-col gap-1 rounded-control border border-border-subtle p-2"
                >
                  <Row justify="between" align="center" gap="xs">
                    <Text variant="caption" weight="medium">
                      {stat.label} {stat.shortLabel}
                    </Text>
                    <Text variant="caption" tone="muted">
                      {stat.formula}
                    </Text>
                  </Row>
                  <Input
                    ariaLabel={`${stat.label} ${stat.shortLabel}`}
                    type="number"
                    min={0}
                    max={999}
                    value={String(data.stats[stat.key])}
                    disabled={disabled}
                    onChange={(value) => updateStat(stat.key, parseNumericInput(value))}
                  />
                </Box>
              ))}
            </Grid>
          </Stack>

          <Divider />

          <Stack gap="sm">
            <Row justify="between" align="center" gap="sm" wrap>
              <Text variant="heading" weight="semibold">
                衍生状态
              </Text>
              <Button
                label="按属性重算"
                variant="ghost"
                size="sm"
                disabled={disabled}
                onClick={handleRecalculateDerived}
              />
            </Row>

            <Grid columns={3} gap="sm">
              <Box className="flex flex-col gap-1 rounded-control border border-border-subtle p-2">
                <Text variant="caption" weight="medium">
                  生命值 HP
                </Text>
                <Row gap="xs" align="center">
                  <Input
                    ariaLabel="HP 当前"
                    type="number"
                    min={0}
                    max={999}
                    value={String(data.status.hp)}
                    disabled={disabled}
                    onChange={(value) => updateStatus('hp', parseNumericInput(value))}
                    className="min-w-0 flex-1"
                  />
                  <Text variant="caption" tone="muted">
                    /
                  </Text>
                  <Input
                    ariaLabel="HP 上限"
                    type="number"
                    min={0}
                    max={999}
                    value={String(data.status.maxHp)}
                    disabled={disabled}
                    onChange={(value) => updateStatus('maxHp', parseNumericInput(value))}
                    className="min-w-0 flex-1"
                  />
                </Row>
              </Box>

              <Box className="flex flex-col gap-1 rounded-control border border-border-subtle p-2">
                <Text variant="caption" weight="medium">
                  魔法值 MP
                </Text>
                <Row gap="xs" align="center">
                  <Input
                    ariaLabel="MP 当前"
                    type="number"
                    min={0}
                    max={999}
                    value={String(data.status.mp)}
                    disabled={disabled}
                    onChange={(value) => updateStatus('mp', parseNumericInput(value))}
                    className="min-w-0 flex-1"
                  />
                  <Text variant="caption" tone="muted">
                    /
                  </Text>
                  <Input
                    ariaLabel="MP 上限"
                    type="number"
                    min={0}
                    max={999}
                    value={String(data.status.maxMp)}
                    disabled={disabled}
                    onChange={(value) => updateStatus('maxMp', parseNumericInput(value))}
                    className="min-w-0 flex-1"
                  />
                </Row>
              </Box>

              <Box className="flex flex-col gap-1 rounded-control border border-border-subtle p-2">
                <Text variant="caption" weight="medium">
                  理智值 SAN
                </Text>
                <Row gap="xs" align="center">
                  <Input
                    ariaLabel="SAN 当前"
                    type="number"
                    min={0}
                    max={999}
                    value={String(data.status.san)}
                    disabled={disabled}
                    onChange={(value) => updateStatus('san', parseNumericInput(value))}
                    className="min-w-0 flex-1"
                  />
                  <Text variant="caption" tone="muted">
                    /
                  </Text>
                  <Input
                    ariaLabel="SAN 上限"
                    type="number"
                    min={0}
                    max={999}
                    value={String(data.status.maxSan)}
                    disabled={disabled}
                    onChange={(value) => updateStatus('maxSan', parseNumericInput(value))}
                    className="min-w-0 flex-1"
                  />
                </Row>
              </Box>
            </Grid>

            <Box className="rounded-control border border-border-subtle px-3 py-2">
              <Grid columns={3} gap="sm">
                <Row justify="between" align="center" gap="xs">
                  <Text variant="caption" tone="muted">
                    伤害加值 DB
                  </Text>
                  <Text variant="caption" tone="accent" weight="semibold">
                    {derived.db}
                  </Text>
                </Row>
                <Row justify="between" align="center" gap="xs">
                  <Text variant="caption" tone="muted">
                    体格 Build
                  </Text>
                  <Text variant="caption" weight="semibold">
                    {String(derived.build)}
                  </Text>
                </Row>
                <Row justify="between" align="center" gap="xs">
                  <Text variant="caption" tone="muted">
                    移动力 MOV
                  </Text>
                  <Text variant="caption" weight="semibold">
                    {String(derived.mov)}
                  </Text>
                </Row>
              </Grid>
            </Box>
          </Stack>

          <Divider />

          <Section title="检定房规" gap="xs">
            <Select
              ariaLabel="检定房规"
              value={String(data.cocRule ?? 2)}
              options={RULE_SELECT_OPTIONS}
              disabled={disabled}
              onChange={(value) =>
                commitData({
                  ...data,
                  cocRule: clampCoc7Int(Number.parseInt(value, 10), 0, 5),
                })
              }
            />
            <Text variant="caption" tone="muted">
              {selectedRule.description}
            </Text>
          </Section>

          <Divider />

          <Stack gap="sm">
            <Row justify="between" align="center" gap="sm">
              <Text variant="heading" weight="semibold">
                技能列表
              </Text>
              <Badge label={`${skillEntries.length} / 128`} tone="neutral" dot={false} />
            </Row>

            <Row gap="xs" wrap>
              {COC7_COMMON_SKILLS.map((preset) => {
                const exists = Object.prototype.hasOwnProperty.call(data.skills, preset.name);
                return (
                  <Button
                    key={preset.name}
                    label={`${preset.name} ${preset.base}`}
                    variant="secondary"
                    size="sm"
                    active={exists}
                    disabled={disabled || exists}
                    onClick={() => handleAddQuickSkill(preset.name, preset.base)}
                  />
                );
              })}
            </Row>

            <Row gap="sm" align="center" wrap>
              <Input
                ariaLabel="新技能名称"
                value={newSkillName}
                placeholder="技能名称，如考古学、射击"
                disabled={disabled}
                onChange={setNewSkillName}
                onSubmit={() => handleAddCustomSkill()}
                className="min-w-0 flex-1"
              />
              <Input
                ariaLabel="新技能数值"
                type="number"
                min={0}
                max={999}
                value={newSkillValue}
                disabled={disabled}
                onChange={setNewSkillValue}
                onSubmit={() => handleAddCustomSkill()}
              />
              <Button
                label="添加技能"
                variant="secondary"
                size="sm"
                disabled={disabled}
                onClick={handleAddCustomSkill}
              />
            </Row>

            {skillError ? (
              <Text variant="caption" tone="danger">
                {skillError}
              </Text>
            ) : null}

            {skillEntries.length === 0 ? (
              <Text variant="caption" tone="muted" className="py-3 text-center">
                暂无技能
              </Text>
            ) : (
              <Grid columns={2} gap="sm">
                {skillEntries.map(([skillName, skillVal]) => (
                  <Box
                    key={skillName}
                    className="rounded-control border border-border-subtle px-2 py-1"
                  >
                    <Row justify="between" align="center" gap="sm">
                      <Text variant="caption" weight="medium" truncate className="min-w-0 flex-1">
                        {skillName}
                      </Text>
                      <Row gap="xs" align="center" className="shrink-0">
                        <Input
                          ariaLabel={`技能 ${skillName}`}
                          type="number"
                          min={0}
                          max={999}
                          value={String(skillVal)}
                          disabled={disabled}
                          onChange={(value) =>
                            handleUpdateSkillValue(skillName, parseNumericInput(value))
                          }
                        />
                        <Button
                          label="删除"
                          variant="ghost"
                          size="sm"
                          disabled={disabled}
                          onClick={() => handleRemoveSkill(skillName)}
                        />
                      </Row>
                    </Row>
                  </Box>
                ))}
              </Grid>
            )}
          </Stack>
        </Stack>
      ) : activeTab === 'st' ? (
        <Stack gap="md">
          <Row justify="between" align="center" gap="sm" wrap>
            <Text variant="heading" weight="semibold">
              .st 属性字符串
            </Text>
            <Button
              label="导出当前卡为 .st"
              variant="ghost"
              size="sm"
              disabled={disabled}
              onClick={() => setStText(exportCoc7ToSt(data))}
            />
          </Row>

          <Textarea
            ariaLabel=".st 导入文本"
            value={stText}
            rows={6}
            disabled={disabled}
            placeholder=".st 力量60体质55体型65敏捷70外貌50智力75意志60教育80幸运50侦查65图书馆70"
            onChange={setStText}
          />

          {stPreview ? (
            <Box className="flex flex-col gap-2 rounded-control border border-border-subtle p-3">
              <Row gap="sm" align="center" wrap>
                <Text variant="caption" weight="semibold">
                  解析预览
                </Text>
                {stPreview.totalMatched > 0 ? (
                  <>
                    <Badge
                      label={`核心属性 ${stPreview.matchedStats.length} 项`}
                      tone="accent"
                      dot={false}
                    />
                    <Badge
                      label={`状态 ${stPreview.matchedStatus.length} 项`}
                      tone="neutral"
                      dot={false}
                    />
                    <Badge
                      label={`技能 ${stPreview.matchedSkills.length} 项`}
                      tone="success"
                      dot={false}
                    />
                  </>
                ) : (
                  <Text variant="caption" tone="warning">
                    未识别到有效属性或技能条目
                  </Text>
                )}
              </Row>

              {stPreview.totalMatched > 0 && stPreviewDerived ? (
                <>
                  <Row gap="md" wrap>
                    <Text variant="caption" tone="muted">
                      {`HP ${stPreview.data.status.hp}/${stPreview.data.status.maxHp}`}
                    </Text>
                    <Text variant="caption" tone="muted">
                      {`MP ${stPreview.data.status.mp}/${stPreview.data.status.maxMp}`}
                    </Text>
                    <Text variant="caption" tone="muted">
                      {`SAN ${stPreview.data.status.san}/${stPreview.data.status.maxSan}`}
                    </Text>
                    <Text variant="caption" tone="muted">
                      {`DB ${stPreviewDerived.db}`}
                    </Text>
                    <Text variant="caption" tone="muted">
                      {`体格 ${stPreviewDerived.build}`}
                    </Text>
                  </Row>

                  {stPreview.matchedSkills.length > 0 ? (
                    <Row gap="xs" align="center" wrap>
                      {stPreview.matchedSkills.slice(0, 12).map((skill) => (
                        <Badge
                          key={skill}
                          label={`${skill} ${stPreview.data.skills[skill]}`}
                          tone="neutral"
                          dot={false}
                        />
                      ))}
                      {stPreview.matchedSkills.length > 12 ? (
                        <Text variant="caption" tone="muted">
                          {`等共 ${stPreview.matchedSkills.length} 项技能`}
                        </Text>
                      ) : null}
                    </Row>
                  ) : null}
                </>
              ) : null}

              {stPreview.warnings.length > 0 ? (
                <Stack gap="xs">
                  {stPreview.warnings.map((warning) => (
                    <Text key={warning} variant="caption" tone="warning">
                      {warning}
                    </Text>
                  ))}
                </Stack>
              ) : null}
            </Box>
          ) : null}

          <Row justify="end">
            <Button
              label="应用到车卡表单并预览"
              variant="primary"
              disabled={disabled || !stPreview || stPreview.totalMatched === 0}
              onClick={handleApplySt}
            />
          </Row>
        </Stack>
      ) : (
        <Stack gap="sm">
          <Textarea
            ariaLabel="高级规则数据 (JSON)"
            value={jsonText}
            rows={14}
            disabled={disabled}
            onChange={handleJsonChange}
          />
          {jsonValidation ? (
            jsonValidation.valid ? (
              <Text variant="caption" tone="success">
                JSON 校验通过
              </Text>
            ) : (
              <Stack gap="xs">
                {jsonValidation.errors.map((err) => (
                  <Text key={err} variant="caption" tone="danger">
                    {err}
                  </Text>
                ))}
              </Stack>
            )
          ) : null}
        </Stack>
      )}
    </Stack>
  );
}
