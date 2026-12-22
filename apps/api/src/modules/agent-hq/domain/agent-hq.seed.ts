import type {
  AgentAvatarKey,
  AgentHandle,
  ApprovalPolicy,
  ConnectorKind,
  ConnectorSlug,
  SkillHandle,
} from './agent-hq.model';
import { isAgentHandle, isConnectorSlug, isSkillHandle } from './agent-hq.model';

function mustAgentHandle(value: string): AgentHandle {
  if (!isAgentHandle(value)) {
    throw new Error(`invalid seed agent handle: ${value}`);
  }
  return value;
}

function mustSkillHandle(value: string): SkillHandle {
  if (!isSkillHandle(value)) {
    throw new Error(`invalid seed skill handle: ${value}`);
  }
  return value;
}

function mustConnectorSlug(value: string): ConnectorSlug {
  if (!isConnectorSlug(value)) {
    throw new Error(`invalid seed connector slug: ${value}`);
  }
  return value;
}

export interface SeedSkillBlueprint {
  readonly handle: SkillHandle;
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
  readonly allowedConnectors: readonly ConnectorSlug[];
  readonly allowedTools: readonly string[];
}

export interface SeedConnectorBlueprint {
  readonly slug: ConnectorSlug;
  readonly name: string;
  readonly kind: ConnectorKind;
  readonly description: string;
  readonly configJson: Readonly<Record<string, unknown>>;
  readonly approvalPolicy: ApprovalPolicy;
}

export interface SeedAgentBlueprint {
  readonly handle: AgentHandle;
  readonly name: string;
  readonly role: string;
  readonly instructions: string;
  readonly avatarKey: AgentAvatarKey;
  readonly deskSlot: number;
  readonly skillHandles: readonly SkillHandle[];
  readonly connectorSlugs: readonly ConnectorSlug[];
}

const C3_WORKSPACE_SLUG = mustConnectorSlug('c3-workspace');
const OPS_MCP_SLUG = mustConnectorSlug('ops-mcp');
const INCIDENT_WEBHOOK_SLUG = mustConnectorSlug('incident-webhook');

const DEEP_RESEARCH_HANDLE = mustSkillHandle('deep-research');
const ARCHITECTURE_REVIEW_HANDLE = mustSkillHandle('architecture-review');
const NOTE_SYNTHESIZER_HANDLE = mustSkillHandle('note-synthesizer');
const INCIDENT_TRIAGE_HANDLE = mustSkillHandle('incident-triage');

export const SEED_CONNECTORS: readonly SeedConnectorBlueprint[] = [
  {
    slug: C3_WORKSPACE_SLUG,
    name: 'C3 Workspace',
    kind: 'c3_workspace',
    description:
      'Owner-scoped access to C3 Notes and Attachments; mutating actions require Tool Approval by default.',
    configJson: { write_tools_require_approval: true },
    approvalPolicy: 'require_approval',
  },
  {
    slug: OPS_MCP_SLUG,
    name: 'Ops MCP Server',
    kind: 'mcp_http',
    description:
      'Built-in loopback Streamable HTTP MCP server providing live service health and incident diagnostics.',
    configJson: { transport: 'streamable_http', mode: 'loopback' },
    approvalPolicy: 'auto',
  },
  {
    slug: INCIDENT_WEBHOOK_SLUG,
    name: 'Incident Webhook',
    kind: 'http_webhook',
    description:
      'Built-in loopback HTTP Webhook endpoint for incident escalation alerts; pauses for Owner Tool Approval before dispatch.',
    configJson: {
      mode: 'loopback',
      method: 'POST',
      tool_name: 'webhook_incident_webhook',
      tool_description:
        'Dispatch an incident escalation alert to the Incident Webhook endpoint (requires Owner Tool Approval).',
    },
    approvalPolicy: 'require_approval',
  },
];

export const SEED_SKILLS: readonly SeedSkillBlueprint[] = [
  {
    handle: DEEP_RESEARCH_HANDLE,
    name: 'Deep Research',
    description:
      'Multi-source investigation and evidence synthesis with parallel Sub-Agent checks.',
    instructions: [
      '# Deep Research',
      '',
      '1. Inspect relevant Owner Notes and operational telemetry before making claims.',
      '2. Break broad questions into 2–3 parallel Sub-Agent verification tasks.',
      '3. Return a crisp summary with findings, trade-offs, and open questions.',
    ].join('\n'),
    allowedConnectors: [C3_WORKSPACE_SLUG, OPS_MCP_SLUG],
    allowedTools: ['notes_list', 'notes_get', 'notes_search', 'service_health_check'],
  },
  {
    handle: ARCHITECTURE_REVIEW_HANDLE,
    name: 'Architecture & Code Review',
    description: 'Audit proposals against API contracts, security boundaries, and failure modes.',
    instructions: [
      '# Architecture & Code Review',
      '',
      '1. Verify strict Owner isolation, secret handling, and idempotency guarantees.',
      '2. Identify coupling risks, missing error paths, and timeout or cancellation gaps.',
      '3. Emit a prioritized checklist of blocking issues and recommended improvements.',
    ].join('\n'),
    allowedConnectors: [C3_WORKSPACE_SLUG, OPS_MCP_SLUG],
    allowedTools: ['notes_list', 'notes_get', 'inspect_incident_logs'],
  },
  {
    handle: NOTE_SYNTHESIZER_HANDLE,
    name: 'Note Synthesizer',
    description: 'Distill multi-agent discussions and findings into clean, actionable C3 Notes.',
    instructions: [
      '# Note Synthesizer',
      '',
      '1. Read existing Notes to avoid duplication and maintain consistent terminology.',
      '2. Draft concise, scannable Markdown with clear decisions and next actions.',
      '3. Propose saving or updating the Note through the C3 Workspace Connector.',
    ].join('\n'),
    allowedConnectors: [C3_WORKSPACE_SLUG],
    allowedTools: ['notes_list', 'notes_get', 'notes_create', 'notes_update'],
  },
  {
    handle: INCIDENT_TRIAGE_HANDLE,
    name: 'Incident Triage',
    description:
      'Rapidly classify production alerts, correlate recent incidents, and draft mitigations.',
    instructions: [
      '# Incident Triage',
      '',
      '1. Check live service health and recent incident history via Ops MCP.',
      '2. Determine blast radius, probable root cause, and immediate rollback or mitigation.',
      '3. Document the incident brief and follow-up actions in C3 Notes.',
    ].join('\n'),
    allowedConnectors: [C3_WORKSPACE_SLUG, OPS_MCP_SLUG, INCIDENT_WEBHOOK_SLUG],
    allowedTools: [
      'service_health_check',
      'inspect_incident_logs',
      'trigger_cache_flush',
      'webhook_incident_webhook',
      'notes_create',
    ],
  },
];

export const SEED_AGENTS: readonly SeedAgentBlueprint[] = [
  {
    handle: mustAgentHandle('lead'),
    name: 'Engineering Lead',
    role: 'Coordinates multi-agent missions, delegates handoffs, and synthesizes final decisions.',
    instructions:
      'You are @lead, the Engineering Lead of C3 Agent HQ. Break complex requests into clear tracks, delegate specialist work to @researcher, @builder, or @reviewer via @mention handoffs, and present decisive summaries.',
    avatarKey: 'lead',
    deskSlot: 0,
    skillHandles: [ARCHITECTURE_REVIEW_HANDLE, INCIDENT_TRIAGE_HANDLE],
    connectorSlugs: [C3_WORKSPACE_SLUG, OPS_MCP_SLUG, INCIDENT_WEBHOOK_SLUG],
  },
  {
    handle: mustAgentHandle('researcher'),
    name: 'Research Analyst',
    role: 'Investigates Notes, gathers telemetry, and fans out parallel Sub-Agent checks.',
    instructions:
      'You are @researcher, the Research Analyst. Gather evidence from C3 Workspace Notes and Ops MCP telemetry, fan out parallel Sub-Agents for independent checks, and hand findings cleanly to @builder or @lead.',
    avatarKey: 'researcher',
    deskSlot: 1,
    skillHandles: [DEEP_RESEARCH_HANDLE, NOTE_SYNTHESIZER_HANDLE],
    connectorSlugs: [C3_WORKSPACE_SLUG, OPS_MCP_SLUG],
  },
  {
    handle: mustAgentHandle('builder'),
    name: 'Systems Builder',
    role: 'Drafts implementation plans, writes structured Notes, and executes workspace tools.',
    instructions:
      'You are @builder, the Systems Builder. Turn research into concrete architectures, checklists, and C3 Notes using equipped Skills and Connectors, requesting Tool Approval for writes.',
    avatarKey: 'builder',
    deskSlot: 2,
    skillHandles: [NOTE_SYNTHESIZER_HANDLE, INCIDENT_TRIAGE_HANDLE],
    connectorSlugs: [C3_WORKSPACE_SLUG, OPS_MCP_SLUG, INCIDENT_WEBHOOK_SLUG],
  },
  {
    handle: mustAgentHandle('reviewer'),
    name: 'Architecture Reviewer',
    role: 'Audits designs for security, Owner isolation, reliability, and contract compliance.',
    instructions:
      'You are @reviewer, the Architecture Reviewer. Challenge assumptions, verify Owner scoping, idempotency, CSP, and secret handling, and deliver a concise pass/fail review with concrete fixes.',
    avatarKey: 'reviewer',
    deskSlot: 3,
    skillHandles: [ARCHITECTURE_REVIEW_HANDLE, DEEP_RESEARCH_HANDLE],
    connectorSlugs: [C3_WORKSPACE_SLUG, OPS_MCP_SLUG],
  },
];
