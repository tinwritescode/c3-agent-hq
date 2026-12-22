import type {
  AgentResponseDto,
  ConnectorListResponseDto,
  OwnerLlmSettingsResponseDto,
  SkillListResponseDto,
} from '@c3/api-contract';
import {
  handleGetOwnerLlmSettings,
  handleListAgents,
  handleListAgentThreads,
  handleListConnectors,
  handleListSkills,
} from '@c3/api-contract/msw';
import { test } from '@c3/web-data-access/testing';
import { expect } from 'vitest';

import { renderApp } from '../testing/render-app';

const NOW = '2026-12-21T12:00:00Z';

const SEED_AGENTS: AgentResponseDto[] = [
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
    skill_ids: ['33333333-3333-4333-8333-333333333333'],
    skill_handles: ['architecture-review'],
    connector_slugs: ['c3-workspace'],
    created_at: NOW,
    updated_at: NOW,
  },
];

const SEED_SKILLS: SkillListResponseDto['items'] = [
  {
    id: '33333333-3333-4333-8333-333333333333',
    owner_id: 'demo',
    handle: 'architecture-review',
    name: 'Architecture & Code Review',
    description: 'Audit proposals against contracts and security.',
    instructions: '# Architecture & Code Review',
    skill_md:
      '---\nhandle: architecture-review\nname: Architecture & Code Review\ndescription: Audit proposals against contracts and security.\nallowedConnectors: [c3-workspace]\nallowedTools: [list_notes]\n---\n\n# Architecture & Code Review',
    allowed_connectors: ['c3-workspace'],
    allowed_tools: ['list_notes'],
    is_starter: true,
    equipped_agent_ids: ['11111111-1111-4111-8111-111111111111'],
    created_at: NOW,
    updated_at: NOW,
  },
];

const SEED_CONNECTORS: ConnectorListResponseDto['items'] = [
  {
    id: '44444444-4444-4444-8444-444444444444',
    owner_id: 'demo',
    slug: 'c3-workspace',
    name: 'C3 Workspace',
    kind: 'c3_workspace',
    description: 'Owner-scoped Notes and Attachments.',
    config: {},
    header_keys: [],
    approval_policy: 'require_approval',
    enabled: true,
    is_builtin: true,
    created_at: NOW,
    updated_at: NOW,
  },
];

const SEED_LLM: OwnerLlmSettingsResponseDto = {
  provider: 'mock',
  base_url: '',
  model: 'gpt-4o-mini',
  has_api_key: false,
  masked_api_key: null,
  updated_at: NOW,
};

test('renders /agents workspace and header navigation links in English', async ({ api }) => {
  api.use(
    handleListAgents({ body: { items: SEED_AGENTS } }),
    handleListSkills({ body: { items: SEED_SKILLS } }),
    handleListConnectors({ body: { items: SEED_CONNECTORS } }),
    handleGetOwnerLlmSettings({ body: SEED_LLM }),
    handleListAgentThreads({ body: { items: [] } }),
  );

  const screen = await renderApp('/agents');

  await expect.element(screen.getByRole('heading', { level: 1, name: 'Agent HQ' })).toBeVisible();
  await expect.element(screen.getByText('Engineering Lead')).toBeVisible();
  await expect
    .element(screen.getByRole('link', { name: 'Notes', exact: true }))
    .toHaveAttribute('href', '/notes');
  await expect
    .element(screen.getByRole('link', { name: 'Agent HQ', exact: true }))
    .toHaveAttribute('href', '/agents');
});

test('renders /vi/agents in Vietnamese and keeps localized nav links', async ({ api }) => {
  api.use(
    handleListAgents({ body: { items: SEED_AGENTS } }),
    handleListSkills({ body: { items: SEED_SKILLS } }),
    handleListConnectors({ body: { items: SEED_CONNECTORS } }),
    handleGetOwnerLlmSettings({ body: SEED_LLM }),
    handleListAgentThreads({ body: { items: [] } }),
  );

  const screen = await renderApp('/vi/agents');

  await expect.element(screen.getByRole('heading', { name: 'Đội ngũ Agent' })).toBeVisible();
  await expect
    .element(screen.getByRole('link', { name: 'Ghi chú', exact: true }))
    .toHaveAttribute('href', '/vi/notes');
  await expect
    .element(screen.getByRole('link', { name: 'Agent HQ', exact: true }))
    .toHaveAttribute('href', '/vi/agents');
});
