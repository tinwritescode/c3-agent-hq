import type {
  AgentResponseDto,
  ConnectorListResponseDto,
  OwnerLlmSettingsResponseDto,
  SkillListResponseDto,
} from '@c3/api-contract';
import {
  handleCreateAgent,
  handleDeleteAgent,
  handleGetOwnerLlmSettings,
  handleListAgents,
  handleListConnectors,
  handleListSkills,
  handleUpdateOwnerLlmSettings,
  problemResponse,
} from '@c3/api-contract/msw';
import { zCreateAgentBody, zUpdateOwnerLlmSettingsBody } from '@c3/api-contract/zod';
import { renderWithApi, test } from '@c3/web-data-access/testing';
import { setTestLocale } from '@c3/web-i18n/testing';
import { HttpResponse } from 'msw';
import { expect } from 'vitest';

import { AgentHqWorkspaceHost } from './agent-hq-workspace-host';

const NOW = '2026-12-21T12:00:00Z';

function seedAgents(): AgentResponseDto[] {
  return [
    {
      id: '11111111-1111-4111-8111-111111111111',
      owner_id: 'demo',
      handle: 'lead',
      name: 'Engineering Lead',
      role: 'Coordinates multi-agent missions.',
      instructions: 'Coordinate team.',
      avatar_key: 'lead',
      desk_slot: 0,
      is_seeded: true,
      skill_handles: ['architecture-review', 'incident-triage'],
      connector_slugs: ['c3-workspace', 'ops-mcp'],
      created_at: NOW,
      updated_at: NOW,
    },
    {
      id: '22222222-2222-4222-8222-222222222222',
      owner_id: 'demo',
      handle: 'researcher',
      name: 'Research Analyst',
      role: 'Investigates Notes and telemetry.',
      instructions: 'Research deeply.',
      avatar_key: 'researcher',
      desk_slot: 1,
      is_seeded: true,
      skill_handles: ['deep-research'],
      connector_slugs: ['c3-workspace', 'ops-mcp'],
      created_at: NOW,
      updated_at: NOW,
    },
  ];
}

function seedSkills(): SkillListResponseDto['items'] {
  return [
    {
      id: '33333333-3333-4333-8333-333333333333',
      owner_id: 'demo',
      handle: 'deep-research',
      name: 'Deep Research',
      description: 'Multi-source investigation with parallel checks.',
      instructions: '# Deep Research',
      allowed_connectors: ['c3-workspace', 'ops-mcp'],
      allowed_tools: ['list_notes', 'get_note'],
      is_starter: true,
      created_at: NOW,
      updated_at: NOW,
    },
  ];
}

function seedConnectors(): ConnectorListResponseDto['items'] {
  return [
    {
      id: '44444444-4444-4444-8444-444444444444',
      owner_id: 'demo',
      slug: 'c3-workspace',
      name: 'C3 Workspace',
      kind: 'c3_workspace',
      description: 'Owner-scoped access to C3 Notes and Attachments.',
      config: { write_tools_require_approval: true },
      header_keys: [],
      approval_policy: 'require_approval',
      enabled: true,
      is_builtin: true,
      created_at: NOW,
      updated_at: NOW,
    },
    {
      id: '55555555-5555-4555-8555-555555555555',
      owner_id: 'demo',
      slug: 'ops-mcp',
      name: 'Ops MCP Server',
      kind: 'mcp_http',
      description: 'Built-in loopback MCP server.',
      config: { mode: 'loopback' },
      header_keys: [],
      approval_policy: 'auto',
      enabled: true,
      is_builtin: true,
      created_at: NOW,
      updated_at: NOW,
    },
  ];
}

function seedLlmSettings(): OwnerLlmSettingsResponseDto {
  return {
    provider: 'mock',
    base_url: '',
    model: 'gpt-4o-mini',
    has_api_key: false,
    masked_api_key: null,
    updated_at: NOW,
  };
}

test('renders seeded Agent Roster, Skill Shelf, Connector Stations, and handles Agent creation and conflict', async ({
  api,
}) => {
  setTestLocale('en');
  let agents = seedAgents();

  api.use(
    handleListAgents(() => HttpResponse.json({ items: agents })),
    handleListSkills({ body: { items: seedSkills() } }),
    handleListConnectors({ body: { items: seedConnectors() } }),
    handleGetOwnerLlmSettings({ body: seedLlmSettings() }),
    handleCreateAgent(async ({ request }) => {
      const payload = zCreateAgentBody.parse(await request.json());
      if (agents.some((a) => a.handle === payload.handle)) {
        return problemResponse({
          title: 'Conflict',
          status: 409,
          detail: 'duplicate handle',
        });
      }
      const created: AgentResponseDto = {
        id: '66666666-6666-4666-8666-666666666666',
        owner_id: 'demo',
        handle: payload.handle,
        name: payload.name,
        role: payload.role,
        instructions: payload.instructions ?? '',
        avatar_key: payload.avatar_key ?? 'operator',
        desk_slot: 2,
        is_seeded: false,
        skill_handles: [],
        connector_slugs: [],
        created_at: NOW,
        updated_at: NOW,
      };
      agents = [...agents, created];
      return HttpResponse.json(created, { status: 201 });
    }),
    handleDeleteAgent(({ params }) => {
      agents = agents.filter((a) => a.id !== params.agentId);
      return new HttpResponse(null, { status: 204 });
    }),
  );

  const screen = await renderWithApi(<AgentHqWorkspaceHost />);

  await expect.element(screen.getByRole('heading', { name: 'Agent HQ' })).toBeVisible();
  await expect.element(screen.getByText('Engineering Lead')).toBeVisible();
  await expect.element(screen.getByText('@lead')).toBeVisible();
  await expect.element(screen.getByText('Research Analyst')).toBeVisible();
  await expect.element(screen.getByText('Deep Research')).toBeVisible();
  await expect.element(screen.getByText('C3 Workspace').first()).toBeVisible();
  await expect.element(screen.getByText('Require approval')).toBeVisible();
  await expect.element(screen.getByText('Ops MCP Server')).toBeVisible();
  await expect.element(screen.getByText('Auto approve')).toBeVisible();

  // Attempting to create an Agent with a conflicting handle displays the localized 409 alert.
  await screen.getByRole('button', { name: 'New Agent' }).click();
  await screen.getByLabelText('Handle').fill('lead');
  await screen.getByLabelText('Name').fill('Duplicate Lead');
  await screen.getByLabelText('Role').fill('Duplicate test');
  await screen.getByRole('button', { name: 'Create Agent' }).click();
  await expect.element(screen.getByRole('alert')).toMatchTextContent(/already exists/i);

  // Changing to a unique handle creates the custom Agent and renders it in the roster.
  await screen.getByLabelText('Handle').fill('security-auditor');
  await screen.getByLabelText('Name').fill('Security Auditor');
  await screen.getByLabelText('Role').fill('Reviews authorization boundaries.');
  await screen.getByRole('button', { name: 'Create Agent' }).click();

  await expect.element(screen.getByText('Security Auditor')).toBeVisible();
  await expect.element(screen.getByText('@security-auditor')).toBeVisible();
});

test('updates Owner LLM settings and shows masked BYOK key without exposing plaintext', async ({
  api,
}) => {
  setTestLocale('en');
  let settings = seedLlmSettings();

  api.use(
    handleListAgents({ body: { items: seedAgents() } }),
    handleListSkills({ body: { items: seedSkills() } }),
    handleListConnectors({ body: { items: seedConnectors() } }),
    handleGetOwnerLlmSettings(() => HttpResponse.json(settings)),
    handleUpdateOwnerLlmSettings(async ({ request }) => {
      const payload = zUpdateOwnerLlmSettingsBody.parse(await request.json());
      const hasKey =
        payload.clear_api_key === true
          ? false
          : payload.api_key !== undefined && payload.api_key.length > 0
            ? true
            : settings.has_api_key;
      settings = {
        provider: payload.provider,
        base_url: payload.base_url ?? '',
        model: payload.model,
        has_api_key: hasKey,
        masked_api_key: hasKey ? '••••7890' : null,
        updated_at: '2026-12-21T12:05:00Z',
      };
      return HttpResponse.json(settings);
    }),
  );

  const screen = await renderWithApi(<AgentHqWorkspaceHost />);

  await expect.element(screen.getByText('Mock provider')).toBeVisible();
  await screen.getByRole('button', { name: 'HQ Settings' }).click();

  await screen.getByLabelText('Provider').selectOptions('openai_compatible');
  await screen.getByLabelText('Base URL').fill('https://api.openai.com/v1');
  await screen.getByLabelText('Model').fill('gpt-4.1-mini');
  await screen.getByLabelText('BYOK API Key (write-only)').fill('sk-secret-key-7890');
  await screen.getByRole('button', { name: 'Save model settings' }).click();

  await expect.element(screen.getByText('Stored key: ••••7890')).toBeVisible();
  await expect.element(screen.getByText('gpt-4.1-mini')).toBeVisible();
  await expect.element(screen.getByLabelText('BYOK API Key (write-only)')).toHaveValue('');
});

test('renders Vietnamese labels when locale is vi', async ({ api }) => {
  setTestLocale('vi');

  api.use(
    handleListAgents({ body: { items: seedAgents() } }),
    handleListSkills({ body: { items: seedSkills() } }),
    handleListConnectors({ body: { items: seedConnectors() } }),
    handleGetOwnerLlmSettings({ body: seedLlmSettings() }),
  );

  const screen = await renderWithApi(<AgentHqWorkspaceHost />);

  await expect.element(screen.getByRole('heading', { name: 'Đội ngũ Agent' })).toBeVisible();
  await expect.element(screen.getByText('Kệ Skill')).toBeVisible();
  await expect.element(screen.getByText('Trạm Connector')).toBeVisible();
  await expect.element(screen.getByText('Cần phê duyệt')).toBeVisible();
});
