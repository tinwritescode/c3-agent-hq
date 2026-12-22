import type { ConnectorListResponseDto, ConnectorTestResponseDto } from '@c3/api-contract';
import {
  createConnectorMutation,
  deleteConnectorMutation,
  listConnectorsQueryKey,
  testConnectorMutation,
  updateConnectorMutation,
} from '@c3/api-contract/react-query';
import { useApiClient } from '@c3/web-data-access/api-client';
import { m } from '@c3/web-i18n';
import { Alert, AlertDescription, AlertTitle } from '@c3/web-ui/alert';
import { Badge } from '@c3/web-ui/badge';
import { Button } from '@c3/web-ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@c3/web-ui/card';
import { AlertIcon, PencilIcon, TrashIcon } from '@c3/web-ui/icon';
import { Input } from '@c3/web-ui/input';
import { Label } from '@c3/web-ui/label';
import { Select } from '@c3/web-ui/select';
import { Textarea } from '@c3/web-ui/textarea';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';

import { formatAgentHqError, type FormattedAgentHqError } from './agent-hq-error';
import type { ConnectorStationKind } from './pixel-hq/office-map';

type ConnectorItem = ConnectorListResponseDto['items'][number];
type ConnectorKind = ConnectorItem['kind'];
type CustomConnectorKind = 'mcp_http' | 'http_webhook';
type ApprovalPolicy = ConnectorItem['approval_policy'];

const WEBHOOK_METHODS = ['POST', 'GET', 'PUT', 'PATCH', 'DELETE'] as const;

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

function isCustomConnectorKind(value: string): value is CustomConnectorKind {
  return value === 'mcp_http' || value === 'http_webhook';
}

function isApprovalPolicy(value: string): value is ApprovalPolicy {
  return value === 'auto' || value === 'require_approval';
}

function readStringConfig(config: Readonly<Record<string, unknown>>, key: string): string {
  const value = config[key];
  return typeof value === 'string' ? value : '';
}

interface ConnectorFormState {
  readonly mode: 'create' | 'edit';
  readonly connectorId?: string | undefined;
  readonly isBuiltin: boolean;
  readonly slugValue: string;
  readonly displayName: string;
  readonly tierKind: CustomConnectorKind;
  readonly endpointUrl: string;
  readonly httpMethod: string;
  readonly policyMode: ApprovalPolicy;
  readonly summaryText: string;
  readonly headerName: string;
  readonly headerValue: string;
}

function emptyConnectorForm(): ConnectorFormState {
  return {
    mode: 'create',
    isBuiltin: false,
    slugValue: '',
    displayName: '',
    tierKind: 'http_webhook',
    endpointUrl: '',
    httpMethod: 'POST',
    policyMode: 'require_approval',
    summaryText: '',
    headerName: '',
    headerValue: '',
  };
}

function editFormFromConnector(connector: ConnectorItem): ConnectorFormState {
  return {
    mode: 'edit',
    connectorId: connector.id,
    isBuiltin: connector.is_builtin,
    slugValue: connector.slug,
    displayName: connector.name,
    tierKind: connector.kind === 'mcp_http' ? 'mcp_http' : 'http_webhook',
    endpointUrl: readStringConfig(connector.config, 'url'),
    httpMethod: readStringConfig(connector.config, 'method') || 'POST',
    policyMode: connector.approval_policy,
    summaryText: connector.description,
    headerName: '',
    headerValue: '',
  };
}

export interface ConnectorDrawerProps {
  readonly connectors: readonly ConnectorItem[];
  readonly highlightedKind?: ConnectorStationKind | undefined;
  readonly focusNonce?: number | undefined;
}

export function ConnectorDrawer({
  connectors,
  highlightedKind,
  focusNonce = 0,
}: ConnectorDrawerProps) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const cardRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (focusNonce > 0 && cardRef.current !== null && 'scrollIntoView' in cardRef.current) {
      cardRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [focusNonce]);

  const slugId = useId();
  const nameId = useId();
  const kindId = useId();
  const urlId = useId();
  const methodId = useId();
  const policyId = useId();
  const descId = useId();
  const headerNameId = useId();
  const headerValueId = useId();

  const [form, setForm] = useState<ConnectorFormState | undefined>(undefined);
  const [actionError, setActionError] = useState<FormattedAgentHqError | undefined>(undefined);
  const [testingId, setTestingId] = useState<string | undefined>(undefined);
  const [testResults, setTestResults] = useState<
    Readonly<Record<string, ConnectorTestResponseDto>>
  >({});

  const createMutation = useMutation({
    ...createConnectorMutation({ client }),
    onSuccess: async () => {
      setActionError(undefined);
      setForm(undefined);
      await queryClient.invalidateQueries({ queryKey: listConnectorsQueryKey({ client }) });
    },
    onError: (err) => {
      setActionError(formatAgentHqError(err));
    },
  });

  const updateMutation = useMutation({
    ...updateConnectorMutation({ client }),
    onSuccess: async () => {
      setActionError(undefined);
      setForm(undefined);
      await queryClient.invalidateQueries({ queryKey: listConnectorsQueryKey({ client }) });
    },
    onError: (err) => {
      setActionError(formatAgentHqError(err));
    },
  });

  const deleteMutation = useMutation({
    ...deleteConnectorMutation({ client }),
    onSuccess: async () => {
      setActionError(undefined);
      await queryClient.invalidateQueries({ queryKey: listConnectorsQueryKey({ client }) });
    },
    onError: (err) => {
      setActionError(formatAgentHqError(err));
    },
  });

  const testMutation = useMutation({
    ...testConnectorMutation({ client }),
    onSuccess: (result) => {
      setActionError(undefined);
      setTestingId(undefined);
      setTestResults((prev) => ({
        ...prev,
        [result.connector_id]: result,
      }));
    },
    onError: (err) => {
      setTestingId(undefined);
      setActionError(formatAgentHqError(err));
    },
  });

  function handleSaveForm(): void {
    if (form === undefined) {
      return;
    }
    setActionError(undefined);

    const trimmedHeaderName = form.headerName.trim();
    const trimmedHeaderValue = form.headerValue.trim();
    const headersPayload =
      trimmedHeaderName !== '' && trimmedHeaderValue !== ''
        ? { [trimmedHeaderName]: trimmedHeaderValue }
        : undefined;

    if (form.mode === 'create') {
      const configPayload: Record<string, unknown> =
        form.tierKind === 'http_webhook'
          ? { url: form.endpointUrl.trim(), method: form.httpMethod }
          : { url: form.endpointUrl.trim() };

      createMutation.mutate({
        client,
        body: {
          slug: form.slugValue.trim(),
          name: form.displayName.trim(),
          kind: form.tierKind,
          description: form.summaryText.trim(),
          config: configPayload,
          approval_policy: form.policyMode,
          ...(headersPayload !== undefined ? { headers: headersPayload } : {}),
        },
      });
      return;
    }

    if (form.connectorId !== undefined) {
      const configPayload = !form.isBuiltin
        ? form.tierKind === 'http_webhook'
          ? { url: form.endpointUrl.trim(), method: form.httpMethod }
          : { url: form.endpointUrl.trim() }
        : undefined;

      updateMutation.mutate({
        client,
        path: { connectorId: form.connectorId },
        body: {
          name: form.displayName.trim(),
          description: form.summaryText.trim(),
          approval_policy: form.policyMode,
          ...(configPayload !== undefined ? { config: configPayload } : {}),
          ...(headersPayload !== undefined ? { headers: headersPayload } : {}),
        },
      });
    }
  }

  function handleTogglePolicy(connector: ConnectorItem): void {
    setActionError(undefined);
    const nextPolicy: ApprovalPolicy =
      connector.approval_policy === 'require_approval' ? 'auto' : 'require_approval';
    updateMutation.mutate({
      client,
      path: { connectorId: connector.id },
      body: { approval_policy: nextPolicy },
    });
  }

  function handleToggleEnabled(connector: ConnectorItem): void {
    setActionError(undefined);
    updateMutation.mutate({
      client,
      path: { connectorId: connector.id },
      body: { enabled: !connector.enabled },
    });
  }

  function handleTestConnector(connector: ConnectorItem): void {
    setActionError(undefined);
    setTestingId(connector.id);
    testMutation.mutate({
      client,
      path: { connectorId: connector.id },
    });
  }

  const isSaving = createMutation.isPending || updateMutation.isPending;

  return (
    <div ref={cardRef}>
      <Card className={highlightedKind !== undefined ? 'ring-primary ring-2' : undefined}>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CardTitle>{m.agents_connectors_heading()}</CardTitle>
              <Badge variant="secondary">
                {m.agents_connectors_count({ count: connectors.length })}
              </Badge>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setActionError(undefined);
                setForm(emptyConnectorForm());
              }}
            >
              {m.agents_connector_new_button()}
            </Button>
          </div>
        </CardHeader>

        <CardContent className="flex flex-col gap-3">
          {actionError ? (
            <Alert variant="destructive">
              <AlertIcon />
              <AlertTitle>{actionError.message}</AlertTitle>
              {actionError.requestId ? (
                <AlertDescription>
                  {m.agents_error_request_id({ requestId: actionError.requestId })}
                </AlertDescription>
              ) : null}
            </Alert>
          ) : null}

          {form ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                handleSaveForm();
              }}
              className="border-border bg-muted/20 flex flex-col gap-3 rounded-xl border p-3.5"
            >
              <p className="text-sm font-semibold">
                {form.mode === 'create'
                  ? m.agents_connector_form_create_heading()
                  : m.agents_connector_form_edit_heading({ name: form.displayName })}
              </p>

              {form.mode === 'create' ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor={slugId}>{m.agents_connector_form_slug_label()}</Label>
                    <Input
                      id={slugId}
                      value={form.slugValue}
                      onChange={(e) => setForm({ ...form, slugValue: e.target.value })}
                      placeholder={m.agents_connector_form_slug_placeholder()}
                      required
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor={kindId}>{m.agents_connector_form_kind_label()}</Label>
                    <Select
                      id={kindId}
                      value={form.tierKind}
                      onChange={(e) => {
                        const next = e.target.value;
                        if (isCustomConnectorKind(next)) {
                          setForm({ ...form, tierKind: next });
                        }
                      }}
                    >
                      <option value="http_webhook">{m.agents_connector_kind_http_webhook()}</option>
                      <option value="mcp_http">{m.agents_connector_kind_mcp_http()}</option>
                    </Select>
                  </div>
                </div>
              ) : null}

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={nameId}>{m.agents_connector_form_name_label()}</Label>
                  <Input
                    id={nameId}
                    value={form.displayName}
                    onChange={(e) => setForm({ ...form, displayName: e.target.value })}
                    placeholder={m.agents_connector_form_name_placeholder()}
                    required
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={policyId}>{m.agents_connector_form_policy_label()}</Label>
                  <Select
                    id={policyId}
                    value={form.policyMode}
                    onChange={(e) => {
                      const next = e.target.value;
                      if (isApprovalPolicy(next)) {
                        setForm({ ...form, policyMode: next });
                      }
                    }}
                  >
                    <option value="require_approval">
                      {m.agents_connector_policy_require_approval()}
                    </option>
                    <option value="auto">{m.agents_connector_policy_auto()}</option>
                  </Select>
                </div>
              </div>

              {!form.isBuiltin ? (
                <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_7.5rem]">
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor={urlId}>{m.agents_connector_form_url_label()}</Label>
                    <Input
                      id={urlId}
                      type="url"
                      value={form.endpointUrl}
                      onChange={(e) => setForm({ ...form, endpointUrl: e.target.value })}
                      placeholder={m.agents_connector_form_url_placeholder()}
                      required
                    />
                  </div>
                  {form.tierKind === 'http_webhook' ? (
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor={methodId}>{m.agents_connector_form_method_label()}</Label>
                      <Select
                        id={methodId}
                        value={form.httpMethod}
                        onChange={(e) => setForm({ ...form, httpMethod: e.target.value })}
                      >
                        {WEBHOOK_METHODS.map((method) => (
                          <option key={method} value={method}>
                            {method}
                          </option>
                        ))}
                      </Select>
                    </div>
                  ) : null}
                </div>
              ) : null}

              <div className="flex flex-col gap-1.5">
                <Label htmlFor={descId}>{m.agents_connector_form_description_label()}</Label>
                <Textarea
                  id={descId}
                  rows={2}
                  value={form.summaryText}
                  onChange={(e) => setForm({ ...form, summaryText: e.target.value })}
                  placeholder={m.agents_connector_form_description_placeholder()}
                />
              </div>

              {!form.isBuiltin ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor={headerNameId}>
                      {m.agents_connector_form_header_name_label()}
                    </Label>
                    <Input
                      id={headerNameId}
                      value={form.headerName}
                      onChange={(e) => setForm({ ...form, headerName: e.target.value })}
                      placeholder={m.agents_connector_form_header_name_placeholder()}
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor={headerValueId}>
                      {m.agents_connector_form_header_value_label()}
                    </Label>
                    <Input
                      id={headerValueId}
                      type="password"
                      autoComplete="off"
                      value={form.headerValue}
                      onChange={(e) => setForm({ ...form, headerValue: e.target.value })}
                      placeholder={m.agents_connector_form_header_value_placeholder()}
                    />
                  </div>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" size="sm" disabled={isSaving}>
                  {isSaving
                    ? m.agents_form_saving()
                    : form.mode === 'create'
                      ? m.agents_connector_form_save_create()
                      : m.agents_connector_form_save_update()}
                </Button>
                {form.mode === 'edit' && !form.isBuiltin && form.connectorId !== undefined ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={isSaving}
                    onClick={() => {
                      if (form.connectorId !== undefined) {
                        updateMutation.mutate({
                          client,
                          path: { connectorId: form.connectorId },
                          body: { clear_headers: true },
                        });
                      }
                    }}
                  >
                    {m.agents_connector_form_clear_headers()}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={isSaving}
                  onClick={() => setForm(undefined)}
                >
                  {m.agents_form_cancel()}
                </Button>
              </div>
            </form>
          ) : null}

          {connectors.map((connector) => {
            const probe = testResults[connector.id];
            const isTesting = testingId === connector.id && testMutation.isPending;

            return (
              <div
                key={connector.id}
                className={`flex flex-col gap-2 rounded-xl border p-3 ${
                  highlightedKind === connector.kind
                    ? 'border-primary bg-primary/5'
                    : 'border-border/70'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-medium">{connector.name}</span>
                    <span className="text-muted-foreground font-mono text-xs">
                      {connector.slug}
                    </span>
                  </div>
                  <Badge
                    variant={
                      connector.approval_policy === 'require_approval' ? 'warning' : 'success'
                    }
                    dot
                  >
                    {approvalPolicyLabel(connector.approval_policy)}
                  </Badge>
                </div>

                <p className="text-muted-foreground text-xs leading-relaxed">
                  {connector.description}
                </p>

                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="secondary">{connectorKindLabel(connector.kind)}</Badge>
                  <Badge variant={connector.enabled ? 'outline' : 'destructive'}>
                    {connector.enabled
                      ? m.agents_connector_enabled_badge()
                      : m.agents_connector_disabled_badge()}
                  </Badge>
                  <Badge variant="outline">
                    {connector.is_builtin
                      ? m.agents_connector_builtin_badge()
                      : m.agents_connector_custom_badge()}
                  </Badge>
                  <Badge variant="outline">
                    {connector.header_keys.length > 0
                      ? m.agents_connector_headers_count({ count: connector.header_keys.length })
                      : m.agents_connector_no_headers()}
                  </Badge>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={isTesting}
                    onClick={() => handleTestConnector(connector)}
                  >
                    {isTesting
                      ? m.agents_connector_testing_button()
                      : m.agents_connector_test_button()}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={updateMutation.isPending}
                    onClick={() => handleTogglePolicy(connector)}
                  >
                    {connector.approval_policy === 'require_approval'
                      ? m.agents_connector_toggle_policy_to_auto()
                      : m.agents_connector_toggle_policy_to_approval()}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={updateMutation.isPending}
                    onClick={() => handleToggleEnabled(connector)}
                  >
                    {connector.enabled
                      ? m.agents_connector_disable_button()
                      : m.agents_connector_enable_button()}
                  </Button>
                  {!connector.is_builtin ? (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-label={m.agents_connector_edit_label({ name: connector.name })}
                        onClick={() => setForm(editFormFromConnector(connector))}
                      >
                        <PencilIcon />
                        {m.agents_connector_edit_button()}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-label={m.agents_connector_delete_label({ name: connector.name })}
                        disabled={deleteMutation.isPending}
                        onClick={() =>
                          deleteMutation.mutate({
                            client,
                            path: { connectorId: connector.id },
                          })
                        }
                      >
                        <TrashIcon />
                        {m.agents_connector_delete_button()}
                      </Button>
                    </>
                  ) : null}
                </div>

                {probe ? (
                  <div className="bg-muted/30 border-border/60 flex flex-col gap-1.5 rounded-lg border p-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Badge variant={probe.ok ? 'success' : 'destructive'} dot>
                        {probe.ok
                          ? m.agents_connector_test_ok({ ms: probe.latency_ms })
                          : m.agents_connector_test_failed({ ms: probe.latency_ms })}
                      </Badge>
                      {probe.tools.length > 0 ? (
                        <span className="text-muted-foreground font-mono">
                          {m.agents_connector_tools_discovered({ count: probe.tools.length })}
                        </span>
                      ) : null}
                    </div>
                    <p className="text-muted-foreground leading-relaxed">{probe.message}</p>
                    {probe.tools.length > 0 ? (
                      <ul className="flex flex-col gap-1 pt-0.5">
                        {probe.tools.map((tool) => (
                          <li
                            key={tool.name}
                            className="flex list-none flex-wrap items-center justify-between gap-1.5"
                          >
                            <span className="font-mono font-medium">{tool.name}</span>
                            <Badge variant={tool.mutating ? 'warning' : 'secondary'}>
                              {tool.mutating
                                ? m.agents_connector_tool_mutating()
                                : m.agents_connector_tool_readonly()}
                            </Badge>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
        </CardContent>
      </Card>
    </div>
  );
}
