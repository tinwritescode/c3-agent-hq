import type {
  AgentResponseDto,
  ConnectorListResponseDto,
  OwnerLlmSettingsResponseDto,
  SkillListResponseDto,
} from '@c3/api-contract';
import {
  cancelAgentRunMutation,
  createAgentMutation,
  createAgentThreadMutation,
  deleteAgentMutation,
  deleteAgentThreadMutation,
  getAgentThreadOptions,
  getAgentThreadQueryKey,
  getOwnerLlmSettingsOptions,
  getOwnerLlmSettingsQueryKey,
  listAgentsOptions,
  listAgentsQueryKey,
  listAgentThreadsOptions,
  listAgentThreadsQueryKey,
  listConnectorsOptions,
  listSkillsOptions,
  startAgentRunMutation,
  updateAgentMutation,
  updateOwnerLlmSettingsMutation,
} from '@c3/api-contract/react-query';
import { useApiClient } from '@c3/web-data-access/api-client';
import { m } from '@c3/web-i18n';
import { Alert, AlertDescription, AlertTitle } from '@c3/web-ui/alert';
import { Badge } from '@c3/web-ui/badge';
import { Button } from '@c3/web-ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@c3/web-ui/card';
import { Empty, EmptyDescription, EmptyTitle } from '@c3/web-ui/empty';
import { AlertIcon, FileIcon, MonitorIcon, PencilIcon, TrashIcon } from '@c3/web-ui/icon';
import { Input } from '@c3/web-ui/input';
import { Label } from '@c3/web-ui/label';
import { Select } from '@c3/web-ui/select';
import { Skeleton } from '@c3/web-ui/skeleton';
import { Textarea } from '@c3/web-ui/textarea';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useId, useState } from 'react';

import { formatAgentHqError, type FormattedAgentHqError } from './agent-hq-error';
import { LiveTracePanel } from './live-trace-panel';
import { type MissionChatMentionPrefill, MissionChatPanel } from './mission-chat-panel';
import type { ConnectorStationKind } from './pixel-hq/office-map';
import type { PixelHqSelection } from './pixel-hq/office-simulation';
import { PixelHqStageHost } from './pixel-hq/pixel-hq-stage-host';
import { type ToolApprovalItem, useAgentRunStream } from './use-agent-run-stream';

const SkillShelfDrawer = lazy(() => import('./skill-shelf-drawer'));

type SkillItem = SkillListResponseDto['items'][number];
type ConnectorItem = ConnectorListResponseDto['items'][number];
type AvatarKey = AgentResponseDto['avatar_key'];
type LlmProvider = OwnerLlmSettingsResponseDto['provider'];
type ConnectorKind = ConnectorItem['kind'];
type ApprovalPolicy = ConnectorItem['approval_policy'];

const AVATAR_KEYS: readonly AvatarKey[] = [
  'lead',
  'researcher',
  'builder',
  'reviewer',
  'operator',
  'architect',
];

function avatarSwatchClass(avatarKey: AvatarKey): string {
  switch (avatarKey) {
    case 'lead':
      return 'bg-primary text-primary-foreground';
    case 'researcher':
      return 'bg-success text-success-foreground';
    case 'builder':
      return 'bg-warning text-warning-foreground';
    case 'reviewer':
      return 'bg-accent text-accent-foreground border';
    case 'operator':
      return 'bg-muted text-foreground border';
    case 'architect':
      return 'bg-foreground text-background';
    default: {
      const _exhaustive: never = avatarKey;
      return _exhaustive;
    }
  }
}

function avatarLabel(avatarKey: AvatarKey): string {
  switch (avatarKey) {
    case 'lead':
      return m.agents_avatar_lead();
    case 'researcher':
      return m.agents_avatar_researcher();
    case 'builder':
      return m.agents_avatar_builder();
    case 'reviewer':
      return m.agents_avatar_reviewer();
    case 'operator':
      return m.agents_avatar_operator();
    case 'architect':
      return m.agents_avatar_architect();
    default: {
      const _exhaustive: never = avatarKey;
      return _exhaustive;
    }
  }
}

function providerLabel(provider: LlmProvider): string {
  switch (provider) {
    case 'mock':
      return m.agents_provider_mock();
    case 'openai_compatible':
      return m.agents_provider_openai_compatible();
    default: {
      const _exhaustive: never = provider;
      return _exhaustive;
    }
  }
}

function connectorKindLabel(kind: ConnectorKind): string {
  switch (kind) {
    case 'c3_workspace':
      return m.agents_connector_kind_c3_workspace();
    case 'mcp_http':
      return m.agents_connector_kind_mcp_http();
    case 'http_webhook':
      return m.agents_connector_kind_http_webhook();
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

function approvalPolicyLabel(policy: ApprovalPolicy): string {
  switch (policy) {
    case 'require_approval':
      return m.agents_connector_policy_require_approval();
    case 'auto':
      return m.agents_connector_policy_auto();
    default: {
      const _exhaustive: never = policy;
      return _exhaustive;
    }
  }
}

function isAvatarKey(value: string): value is AvatarKey {
  return AVATAR_KEYS.some((key) => key === value);
}

function isLlmProvider(value: string): value is LlmProvider {
  return value === 'mock' || value === 'openai_compatible';
}

interface AgentFormState {
  readonly mode: 'create' | 'edit';
  readonly agentId?: string | undefined;
  readonly handle: string;
  readonly name: string;
  readonly role: string;
  readonly instructions: string;
  readonly avatarKey: AvatarKey;
}

function emptyCreateForm(): AgentFormState {
  return {
    mode: 'create',
    handle: '',
    name: '',
    role: '',
    instructions: '',
    avatarKey: 'operator',
  };
}

function editFormFromAgent(agent: AgentResponseDto): AgentFormState {
  return {
    mode: 'edit',
    agentId: agent.id,
    handle: agent.handle,
    name: agent.name,
    role: agent.role,
    instructions: agent.instructions,
    avatarKey: agent.avatar_key,
  };
}

function ErrorBanner({ error }: { readonly error: FormattedAgentHqError }) {
  return (
    <Alert variant="destructive">
      <AlertIcon />
      <AlertTitle>{error.message}</AlertTitle>
      {error.requestId ? (
        <AlertDescription>
          {m.agents_error_request_id({ requestId: error.requestId })}
        </AlertDescription>
      ) : null}
    </Alert>
  );
}

function LlmSettingsPanel({
  settings,
  onSaved,
}: {
  readonly settings: OwnerLlmSettingsResponseDto;
  readonly onSaved: () => void;
}) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const providerId = useId();
  const baseUrlId = useId();
  const modelId = useId();
  const apiKeyId = useId();

  const [provider, setProvider] = useState<LlmProvider>(settings.provider);
  const [baseUrl, setBaseUrl] = useState(settings.base_url);
  const [model, setModel] = useState(settings.model);
  const [apiKey, setApiKey] = useState('');
  const [savedNotice, setSavedNotice] = useState(false);
  const [formError, setFormError] = useState<FormattedAgentHqError | undefined>(undefined);

  const mutation = useMutation({
    ...updateOwnerLlmSettingsMutation({ client }),
    onSuccess: async () => {
      setApiKey('');
      setFormError(undefined);
      setSavedNotice(true);
      await queryClient.invalidateQueries({
        queryKey: getOwnerLlmSettingsQueryKey({ client }),
      });
      onSaved();
    },
    onError: (err) => {
      setSavedNotice(false);
      setFormError(formatAgentHqError(err));
    },
  });

  function submitSettings() {
    setSavedNotice(false);
    setFormError(undefined);
    mutation.mutate({
      client,
      body: {
        provider,
        base_url: baseUrl.trim(),
        model: model.trim(),
        ...(apiKey.trim() !== '' ? { api_key: apiKey.trim() } : {}),
      },
    });
  }

  function handleClearKey() {
    setSavedNotice(false);
    setFormError(undefined);
    mutation.mutate({
      client,
      body: {
        provider,
        base_url: baseUrl.trim(),
        model: model.trim(),
        clear_api_key: true,
      },
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{m.agents_llm_heading()}</CardTitle>
        <CardDescription>{m.agents_llm_description()}</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            submitSettings();
          }}
          className="flex flex-col gap-4"
        >
          {formError ? <ErrorBanner error={formError} /> : null}
          {savedNotice ? (
            <Alert>
              <AlertDescription>{m.agents_llm_saved()}</AlertDescription>
            </Alert>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-2">
              <Label htmlFor={providerId}>{m.agents_llm_provider_label()}</Label>
              <Select
                id={providerId}
                value={provider}
                onChange={(e) => {
                  const next = e.target.value;
                  if (isLlmProvider(next)) {
                    setProvider(next);
                  }
                }}
              >
                <option value="mock">{m.agents_provider_mock()}</option>
                <option value="openai_compatible">{m.agents_provider_openai_compatible()}</option>
              </Select>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor={modelId}>{m.agents_llm_model_label()}</Label>
              <Input
                id={modelId}
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder={m.agents_llm_model_placeholder()}
                required
              />
            </div>
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor={baseUrlId}>{m.agents_llm_base_url_label()}</Label>
            <Input
              id={baseUrlId}
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder={m.agents_llm_base_url_placeholder()}
            />
          </div>
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor={apiKeyId}>{m.agents_llm_api_key_label()}</Label>
              <span className="text-muted-foreground text-xs">
                {settings.has_api_key && settings.masked_api_key
                  ? m.agents_llm_key_stored({ masked: settings.masked_api_key })
                  : m.agents_llm_key_unset()}
              </span>
            </div>
            <Input
              id={apiKeyId}
              type="password"
              autoComplete="off"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={m.agents_llm_api_key_placeholder()}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" disabled={mutation.isPending}>
              {mutation.isPending ? m.agents_form_saving() : m.agents_llm_save()}
            </Button>
            {settings.has_api_key ? (
              <Button
                type="button"
                variant="outline"
                onClick={handleClearKey}
                disabled={mutation.isPending}
              >
                {m.agents_llm_clear_key()}
              </Button>
            ) : null}
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function AgentEditorCard({
  form,
  onChange,
  onClose,
}: {
  readonly form: AgentFormState;
  readonly onChange: (next: AgentFormState) => void;
  readonly onClose: () => void;
}) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const handleId = useId();
  const nameId = useId();
  const roleId = useId();
  const avatarId = useId();
  const instructionsId = useId();
  const [formError, setFormError] = useState<FormattedAgentHqError | undefined>(undefined);

  const createMutation = useMutation({
    ...createAgentMutation({ client }),
    onSuccess: async () => {
      setFormError(undefined);
      await queryClient.invalidateQueries({ queryKey: listAgentsQueryKey({ client }) });
      onClose();
    },
    onError: (err) => {
      setFormError(formatAgentHqError(err));
    },
  });

  const updateMutation = useMutation({
    ...updateAgentMutation({ client }),
    onSuccess: async () => {
      setFormError(undefined);
      await queryClient.invalidateQueries({ queryKey: listAgentsQueryKey({ client }) });
      onClose();
    },
    onError: (err) => {
      setFormError(formatAgentHqError(err));
    },
  });

  const isPending = createMutation.isPending || updateMutation.isPending;

  function submitAgent() {
    setFormError(undefined);
    if (form.mode === 'create') {
      createMutation.mutate({
        client,
        body: {
          handle: form.handle.trim(),
          name: form.name.trim(),
          role: form.role.trim(),
          instructions: form.instructions.trim(),
          avatar_key: form.avatarKey,
        },
      });
    } else if (form.agentId) {
      updateMutation.mutate({
        client,
        path: { agentId: form.agentId },
        body: {
          handle: form.handle.trim(),
          name: form.name.trim(),
          role: form.role.trim(),
          instructions: form.instructions.trim(),
          avatar_key: form.avatarKey,
        },
      });
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          {form.mode === 'create'
            ? m.agents_form_create_heading()
            : m.agents_form_edit_heading({ handle: form.handle })}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            submitAgent();
          }}
          className="flex flex-col gap-4"
        >
          {formError ? <ErrorBanner error={formError} /> : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-2">
              <Label htmlFor={handleId}>{m.agents_form_handle_label()}</Label>
              <Input
                id={handleId}
                value={form.handle}
                onChange={(e) => onChange({ ...form, handle: e.target.value })}
                placeholder={m.agents_form_handle_placeholder()}
                required
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor={nameId}>{m.agents_form_name_label()}</Label>
              <Input
                id={nameId}
                value={form.name}
                onChange={(e) => onChange({ ...form, name: e.target.value })}
                placeholder={m.agents_form_name_placeholder()}
                required
              />
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_12rem]">
            <div className="flex flex-col gap-2">
              <Label htmlFor={roleId}>{m.agents_form_role_label()}</Label>
              <Input
                id={roleId}
                value={form.role}
                onChange={(e) => onChange({ ...form, role: e.target.value })}
                placeholder={m.agents_form_role_placeholder()}
                required
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor={avatarId}>{m.agents_form_avatar_label()}</Label>
              <Select
                id={avatarId}
                value={form.avatarKey}
                onChange={(e) => {
                  const next = e.target.value;
                  if (isAvatarKey(next)) {
                    onChange({ ...form, avatarKey: next });
                  }
                }}
              >
                {AVATAR_KEYS.map((key) => (
                  <option key={key} value={key}>
                    {avatarLabel(key)}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor={instructionsId}>{m.agents_form_instructions_label()}</Label>
            <Textarea
              id={instructionsId}
              rows={3}
              value={form.instructions}
              onChange={(e) => onChange({ ...form, instructions: e.target.value })}
              placeholder={m.agents_form_instructions_placeholder()}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" disabled={isPending}>
              {isPending
                ? m.agents_form_saving()
                : form.mode === 'create'
                  ? m.agents_form_save_create()
                  : m.agents_form_save_update()}
            </Button>
            <Button type="button" variant="ghost" onClick={onClose} disabled={isPending}>
              {m.agents_form_cancel()}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function SkillShelfSummary({
  skills,
  highlighted,
  onOpenDrawer,
}: {
  readonly skills: readonly SkillItem[];
  readonly highlighted: boolean;
  readonly onOpenDrawer: (skillId?: string) => void;
}) {
  return (
    <Card className={highlighted ? 'ring-primary ring-2' : undefined}>
      <CardHeader>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CardTitle>{m.agents_skills_heading()}</CardTitle>
            <Badge variant="secondary">{m.agents_skills_count({ count: skills.length })}</Badge>
          </div>
          <Button type="button" size="sm" variant="outline" onClick={() => onOpenDrawer()}>
            {m.agents_skills_open_drawer()}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {skills.map((skill) => (
          <button
            key={skill.id}
            type="button"
            onClick={() => onOpenDrawer(skill.id)}
            className="border-border/70 hover:bg-muted/40 flex flex-col gap-1.5 rounded-xl border p-3 text-left transition-colors"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs font-semibold">/{skill.handle}</span>
                <span className="text-sm font-medium">{skill.name}</span>
              </div>
              <Badge variant={skill.is_starter ? 'outline' : 'secondary'}>
                {skill.is_starter
                  ? m.agents_skills_starter_badge()
                  : m.agents_skills_custom_badge()}
              </Badge>
            </div>
            <p className="text-muted-foreground text-xs leading-relaxed">{skill.description}</p>
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <Badge variant="secondary">
                {m.agents_skills_tools_count({ count: skill.allowed_tools.length })}
              </Badge>
              <Badge variant="outline">
                {m.agents_skills_equipped_count({ count: skill.equipped_agent_ids.length })}
              </Badge>
              {skill.allowed_connectors.map((slug) => (
                <Badge key={slug} variant="outline">
                  {slug}
                </Badge>
              ))}
            </div>
          </button>
        ))}
      </CardContent>
    </Card>
  );
}

function ConnectorStationsSummary({
  connectors,
  highlightedKind,
}: {
  readonly connectors: readonly ConnectorItem[];
  readonly highlightedKind: ConnectorStationKind | undefined;
}) {
  return (
    <Card className={highlightedKind !== undefined ? 'ring-primary ring-2' : undefined}>
      <CardHeader>
        <div className="flex items-center justify-between gap-2">
          <CardTitle>{m.agents_connectors_heading()}</CardTitle>
          <Badge variant="secondary">
            {m.agents_connectors_count({ count: connectors.length })}
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {connectors.map((connector) => (
          <div
            key={connector.id}
            className={`flex flex-col gap-1.5 rounded-xl border p-3 ${
              highlightedKind === connector.kind
                ? 'border-primary bg-primary/5'
                : 'border-border/70'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium">{connector.name}</span>
                <span className="text-muted-foreground font-mono text-xs">{connector.slug}</span>
              </div>
              <Badge
                variant={connector.approval_policy === 'require_approval' ? 'warning' : 'success'}
                dot
              >
                {approvalPolicyLabel(connector.approval_policy)}
              </Badge>
            </div>
            <p className="text-muted-foreground text-xs leading-relaxed">{connector.description}</p>
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <Badge variant="secondary">{connectorKindLabel(connector.kind)}</Badge>
              <Badge variant="outline">
                {connector.header_keys.length > 0
                  ? m.agents_connector_headers_count({ count: connector.header_keys.length })
                  : m.agents_connector_no_headers()}
              </Badge>
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

export interface AgentHqWorkspaceProps {
  readonly extraPendingApprovals?: readonly ToolApprovalItem[] | undefined;
  readonly extraActiveSkillHandles?: readonly string[] | undefined;
  readonly onOpenSkills?: (() => void) | undefined;
  readonly onOpenConnectors?: ((kind: ConnectorStationKind) => void) | undefined;
  readonly onFocusApproval?: ((approval: ToolApprovalItem) => void) | undefined;
}

export default function AgentHqWorkspace({
  extraPendingApprovals,
  extraActiveSkillHandles,
  onOpenSkills,
  onOpenConnectors,
  onFocusApproval,
}: AgentHqWorkspaceProps = {}) {
  const client = useApiClient();
  const queryClient = useQueryClient();

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [skillDrawerOpen, setSkillDrawerOpen] = useState(false);
  const [drawerSkillId, setDrawerSkillId] = useState<string | undefined>(undefined);
  const [agentForm, setAgentForm] = useState<AgentFormState | undefined>(undefined);
  const [deleteError, setDeleteError] = useState<FormattedAgentHqError | undefined>(undefined);
  const [chatError, setChatError] = useState<FormattedAgentHqError | undefined>(undefined);
  const [selectedThreadId, setSelectedThreadId] = useState<string | undefined>(undefined);
  const [streamingRunId, setStreamingRunId] = useState<string | undefined>(undefined);
  const [selectedEntity, setSelectedEntity] = useState<PixelHqSelection | undefined>(undefined);
  const [prefillMention, setPrefillMention] = useState<MissionChatMentionPrefill | undefined>(
    undefined,
  );

  const agentsQuery = useQuery(listAgentsOptions({ client }));
  const skillsQuery = useQuery(listSkillsOptions({ client }));
  const connectorsQuery = useQuery(listConnectorsOptions({ client }));
  const llmQuery = useQuery(getOwnerLlmSettingsOptions({ client }));
  const threadsQuery = useQuery(listAgentThreadsOptions({ client }));

  const threads = threadsQuery.data?.items ?? [];
  const activeThreadId =
    selectedThreadId !== undefined && threads.some((t) => t.id === selectedThreadId)
      ? selectedThreadId
      : threads[0]?.id;

  const threadDetailQuery = useQuery({
    ...getAgentThreadOptions({
      client,
      path: { threadId: activeThreadId ?? '' },
    }),
    // Only fetch thread detail when an Agent Thread exists and is selected.
    enabled: activeThreadId !== undefined,
  });

  const latestPersistedRun = threadDetailQuery.data?.runs[0];
  const activeRunId =
    streamingRunId ??
    (latestPersistedRun !== undefined &&
    (latestPersistedRun.status === 'queued' || latestPersistedRun.status === 'running')
      ? latestPersistedRun.id
      : undefined);

  const liveRun = useAgentRunStream({
    threadId: activeThreadId,
    threadDetail: threadDetailQuery.data,
    activeRunId,
    onRunSettled: () => {
      setStreamingRunId(undefined);
      void queryClient.invalidateQueries({ queryKey: listAgentThreadsQueryKey({ client }) });
      if (activeThreadId !== undefined) {
        void queryClient.invalidateQueries({
          queryKey: getAgentThreadQueryKey({ client, path: { threadId: activeThreadId } }),
        });
      }
    },
  });

  const createThreadMutation = useMutation({
    ...createAgentThreadMutation({ client }),
    onSuccess: async (created) => {
      setChatError(undefined);
      setStreamingRunId(undefined);
      setSelectedThreadId(created.id);
      await queryClient.invalidateQueries({ queryKey: listAgentThreadsQueryKey({ client }) });
    },
    onError: (err) => {
      setChatError(formatAgentHqError(err));
    },
  });

  const deleteThreadMutation = useMutation({
    ...deleteAgentThreadMutation({ client }),
    onSuccess: async () => {
      setChatError(undefined);
      setStreamingRunId(undefined);
      setSelectedThreadId(undefined);
      await queryClient.invalidateQueries({ queryKey: listAgentThreadsQueryKey({ client }) });
    },
    onError: (err) => {
      setChatError(formatAgentHqError(err));
    },
  });

  const startRunMutation = useMutation({
    ...startAgentRunMutation({ client }),
    onError: (err) => {
      setChatError(formatAgentHqError(err));
    },
  });

  const cancelRunMutation = useMutation({
    ...cancelAgentRunMutation({ client }),
    onSuccess: async (cancelled) => {
      setChatError(undefined);
      setStreamingRunId(undefined);
      liveRun.recordRunUpdated(cancelled);
      await queryClient.invalidateQueries({ queryKey: listAgentThreadsQueryKey({ client }) });
      if (activeThreadId !== undefined) {
        await queryClient.invalidateQueries({
          queryKey: getAgentThreadQueryKey({ client, path: { threadId: activeThreadId } }),
        });
      }
    },
    onError: (err) => {
      setChatError(formatAgentHqError(err));
    },
  });

  const deleteMutation = useMutation({
    ...deleteAgentMutation({ client }),
    onSuccess: async () => {
      setDeleteError(undefined);
      await queryClient.invalidateQueries({ queryKey: listAgentsQueryKey({ client }) });
    },
    onError: (err) => {
      setDeleteError(formatAgentHqError(err));
    },
  });

  async function handleSendMessage(content: string): Promise<void> {
    setChatError(undefined);
    try {
      let threadId = activeThreadId;
      if (threadId === undefined) {
        const created = await createThreadMutation.mutateAsync({
          client,
          body: {},
        });
        threadId = created.id;
        setSelectedThreadId(threadId);
      }
      const started = await startRunMutation.mutateAsync({
        client,
        path: { threadId },
        body: { content },
      });
      liveRun.recordRunStarted(started.run, started.owner_message);
      setStreamingRunId(started.run.id);
      void queryClient.invalidateQueries({ queryKey: listAgentThreadsQueryKey({ client }) });
    } catch (err) {
      setChatError(formatAgentHqError(err));
    }
  }

  function handleCancelRun(): void {
    const runId = liveRun.run?.id ?? activeRunId;
    if (runId === undefined) {
      return;
    }
    cancelRunMutation.mutate({
      client,
      path: { runId },
    });
  }

  const isLoading =
    agentsQuery.isPending ||
    skillsQuery.isPending ||
    connectorsQuery.isPending ||
    llmQuery.isPending ||
    threadsQuery.isPending;

  const firstError =
    agentsQuery.error ??
    skillsQuery.error ??
    connectorsQuery.error ??
    llmQuery.error ??
    threadsQuery.error;

  if (isLoading) {
    return (
      <output aria-label={m.agents_loading_label()} className="flex flex-col gap-6">
        <Skeleton className="h-14 w-full rounded-2xl" />
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <Skeleton className="h-96 w-full rounded-2xl" />
          <div className="flex flex-col gap-4">
            <Skeleton className="h-44 w-full rounded-2xl" />
            <Skeleton className="h-44 w-full rounded-2xl" />
          </div>
        </div>
      </output>
    );
  }

  if (firstError) {
    return <ErrorBanner error={formatAgentHqError(firstError)} />;
  }

  const agents = agentsQuery.data?.items ?? [];
  const skills = skillsQuery.data?.items ?? [];
  const connectors = connectorsQuery.data?.items ?? [];
  const llmSettings = llmQuery.data;

  const mergedToolApprovals =
    extraPendingApprovals !== undefined && extraPendingApprovals.length > 0
      ? [
          ...liveRun.toolApprovals,
          ...extraPendingApprovals.filter(
            (item) => !liveRun.toolApprovals.some((existing) => existing.id === item.id),
          ),
        ]
      : liveRun.toolApprovals;

  const activeSkillHandles = [
    ...(liveRun.run?.active_skill_handles ?? []),
    ...(extraActiveSkillHandles ?? []),
  ];

  function handleSelectAgentFromStage(agent: AgentResponseDto): void {
    setSelectedEntity({ kind: 'agent', handle: agent.handle, agentId: agent.id });
    setPrefillMention((prev) => ({
      handle: agent.handle,
      nonce: (prev?.nonce ?? 0) + 1,
    }));
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-3xl font-semibold tracking-tight">
              {m.agents_workspace_heading()}
            </h1>
            {llmSettings ? (
              <Badge variant={llmSettings.provider === 'mock' ? 'secondary' : 'success'} dot>
                {providerLabel(llmSettings.provider)}
              </Badge>
            ) : null}
            {llmSettings ? <Badge variant="outline">{llmSettings.model}</Badge> : null}
          </div>
          <p className="text-muted-foreground text-sm">{m.agents_workspace_subtitle()}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setDrawerSkillId(undefined);
              setSkillDrawerOpen(true);
            }}
          >
            <FileIcon />
            {m.agents_skills_heading()}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setAgentForm(emptyCreateForm())}
          >
            {m.agents_new_agent_button()}
          </Button>
          <Button
            type="button"
            variant={settingsOpen ? 'secondary' : 'default'}
            size="sm"
            onClick={() => setSettingsOpen((prev) => !prev)}
          >
            <MonitorIcon />
            {settingsOpen ? m.agents_close_settings() : m.agents_open_settings()}
          </Button>
        </div>
      </div>

      {deleteError ? <ErrorBanner error={deleteError} /> : null}

      {agentForm ? (
        <AgentEditorCard
          form={agentForm}
          onChange={setAgentForm}
          onClose={() => setAgentForm(undefined)}
        />
      ) : null}

      {settingsOpen && llmSettings ? (
        <LlmSettingsPanel
          key={`${llmSettings.provider}-${llmSettings.model}-${llmSettings.base_url}-${llmSettings.updated_at}`}
          settings={llmSettings}
          onSaved={() => {}}
        />
      ) : null}

      <PixelHqStageHost
        agents={agents}
        connectors={connectors}
        skillsCount={skills.length}
        activeSkillHandles={activeSkillHandles}
        isStreaming={liveRun.isStreaming}
        agentStates={liveRun.agentStates}
        activeHandoff={liveRun.activeHandoff}
        activeToolCall={liveRun.activeToolCall}
        subAgentSpans={liveRun.subAgentSpans}
        toolApprovals={mergedToolApprovals}
        selectedEntity={selectedEntity}
        onSelectAgent={handleSelectAgentFromStage}
        onSelectSubAgent={(spanId) => {
          setSelectedEntity({ kind: 'sub_agent', spanId });
        }}
        onSelectSkills={() => {
          setSelectedEntity({ kind: 'skills' });
          setDrawerSkillId(undefined);
          setSkillDrawerOpen(true);
          onOpenSkills?.();
        }}
        onSelectConnector={(kind) => {
          setSelectedEntity({ kind: 'connector', connectorKind: kind });
          onOpenConnectors?.(kind);
        }}
        onFocusApproval={(approval) => {
          const matchedConnector = connectors.find((item) => item.id === approval.connector_id);
          setSelectedEntity({
            kind: 'connector',
            connectorKind: matchedConnector?.kind ?? 'c3_workspace',
          });
          onFocusApproval?.(approval);
        }}
      />

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <MissionChatPanel
          agents={agents}
          skills={skills}
          threads={threads}
          activeThreadId={activeThreadId}
          messages={liveRun.messages}
          streamingMessage={liveRun.streamingMessage}
          isStreaming={liveRun.isStreaming}
          isStartingRun={startRunMutation.isPending || createThreadMutation.isPending}
          isCancellingRun={cancelRunMutation.isPending}
          activeAgentHandle={liveRun.activeAgentHandle}
          activeAgentStatus={
            liveRun.activeAgentHandle !== undefined
              ? liveRun.agentStates[liveRun.activeAgentHandle]
              : undefined
          }
          activeHandoff={liveRun.activeHandoff}
          prefillMention={prefillMention}
          error={chatError ?? liveRun.streamError}
          onSelectThread={(threadId) => {
            setChatError(undefined);
            setStreamingRunId(undefined);
            setSelectedThreadId(threadId);
          }}
          onCreateThread={() => {
            createThreadMutation.mutate({ client, body: {} });
          }}
          onDeleteThread={(threadId) => {
            deleteThreadMutation.mutate({ client, path: { threadId } });
          }}
          onSendMessage={(content) => {
            void handleSendMessage(content);
          }}
          onCancelRun={handleCancelRun}
        />

        <LiveTracePanel
          run={liveRun.run}
          steps={liveRun.steps}
          subAgentSpans={liveRun.subAgentSpans}
          selectedSpanId={selectedEntity?.kind === 'sub_agent' ? selectedEntity.spanId : undefined}
        />
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <section aria-labelledby="agent-roster-heading" className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <h2 id="agent-roster-heading" className="text-lg font-semibold tracking-tight">
              {m.agents_roster_heading()}
            </h2>
            <Badge variant="secondary">{m.agents_roster_count({ count: agents.length })}</Badge>
          </div>

          {agents.length === 0 ? (
            <Empty>
              <EmptyTitle>{m.agents_roster_empty_title()}</EmptyTitle>
              <EmptyDescription>{m.agents_roster_empty_description()}</EmptyDescription>
            </Empty>
          ) : (
            <ul className="flex flex-col gap-2.5">
              {agents.map((agent) => {
                const isSelected =
                  selectedEntity?.kind === 'agent' && selectedEntity.agentId === agent.id;
                return (
                  <li key={agent.id} className="list-none">
                    <Card
                      className={`gap-3 py-3.5 ${isSelected ? 'border-primary ring-primary/40 ring-2' : ''}`}
                    >
                      <CardContent className="flex flex-col gap-2.5 px-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-3">
                            <div
                              aria-hidden="true"
                              className={`flex size-9 shrink-0 items-center justify-center rounded-lg font-mono text-xs font-bold uppercase ${avatarSwatchClass(agent.avatar_key)}`}
                            >
                              {agent.handle.slice(0, 2)}
                            </div>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="truncate text-sm font-semibold">{agent.name}</span>
                                <span className="text-muted-foreground font-mono text-xs">
                                  @{agent.handle}
                                </span>
                                <Badge variant={agent.is_seeded ? 'secondary' : 'outline'}>
                                  {agent.is_seeded
                                    ? m.agents_agent_seeded_badge()
                                    : m.agents_agent_custom_badge()}
                                </Badge>
                              </div>
                              <p className="text-muted-foreground text-xs">{agent.role}</p>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-1">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => handleSelectAgentFromStage(agent)}
                            >
                              {m.agents_hq_selected_target_button({ handle: agent.handle })}
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              aria-label={m.agents_skills_agent_manage_label({ name: agent.name })}
                              onClick={() => {
                                setDrawerSkillId(agent.skill_ids[0]);
                                setSkillDrawerOpen(true);
                              }}
                            >
                              <FileIcon />
                              {m.agents_skills_agent_manage_button()}
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              aria-label={m.agents_agent_edit_label({ name: agent.name })}
                              onClick={() => setAgentForm(editFormFromAgent(agent))}
                            >
                              <PencilIcon />
                              {m.agents_agent_edit_button()}
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              aria-label={m.agents_agent_delete_label({ name: agent.name })}
                              disabled={deleteMutation.isPending}
                              onClick={() =>
                                deleteMutation.mutate({
                                  client,
                                  path: { agentId: agent.id },
                                })
                              }
                            >
                              <TrashIcon />
                              {m.agents_agent_delete_button()}
                            </Button>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          <Badge variant="outline">
                            {m.agents_agent_desk_label({ slot: agent.desk_slot + 1 })}
                          </Badge>
                          <Badge variant="outline">{avatarLabel(agent.avatar_key)}</Badge>
                          {agent.skill_handles.map((handle) => (
                            <Badge key={handle} variant="secondary">
                              /{handle}
                            </Badge>
                          ))}
                          {agent.connector_slugs.map((slug) => (
                            <Badge key={slug} variant="outline">
                              {slug}
                            </Badge>
                          ))}
                        </div>
                      </CardContent>
                    </Card>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <aside className="flex flex-col gap-4">
          <SkillShelfSummary
            skills={skills}
            highlighted={selectedEntity?.kind === 'skills'}
            onOpenDrawer={(skillId) => {
              setDrawerSkillId(skillId);
              setSkillDrawerOpen(true);
            }}
          />
          <ConnectorStationsSummary
            connectors={connectors}
            highlightedKind={
              selectedEntity?.kind === 'connector' ? selectedEntity.connectorKind : undefined
            }
          />
        </aside>
      </div>

      {skillDrawerOpen ? (
        <Suspense fallback={null}>
          <SkillShelfDrawer
            key={drawerSkillId ?? 'default'}
            open={skillDrawerOpen}
            onClose={() => setSkillDrawerOpen(false)}
            skills={skills}
            agents={agents}
            connectors={connectors}
            initialSelectedSkillId={drawerSkillId}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
