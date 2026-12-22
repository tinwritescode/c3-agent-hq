import type { AgentRecord, ConnectorKind, LlmProvider, SkillRecord } from './agent-hq.model';
import type { SubAgentSpanStatus } from './agent-orchestration.model';

export interface LlmResolvedConfig {
  readonly provider: LlmProvider;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
}

export interface LlmChatMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
  readonly agentHandle?: string | undefined;
}

/**
 * Extensible tool descriptor seam so Connector tools (#5) can be surfaced directly to any LLM adapter.
 */
export interface LlmToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parametersSchema: Readonly<Record<string, unknown>>;
  readonly connectorSlug?: string | undefined;
  readonly connectorKind?: ConnectorKind | undefined;
}

export interface LlmToolCallRequest {
  readonly toolName: string;
  readonly args: Readonly<Record<string, unknown>>;
}

export interface LlmToolResultSummary {
  readonly toolName: string;
  readonly connectorSlug: string;
  readonly status: 'completed' | 'failed' | 'rejected';
  readonly summary: string;
  readonly output: Readonly<Record<string, unknown>>;
}

export interface LlmSubAgentSpec {
  readonly label: string;
  readonly task: string;
}

export interface LlmSubAgentFinding {
  readonly label: string;
  readonly task: string;
  readonly status: SubAgentSpanStatus;
  readonly resultText: string;
}

export interface LlmHandoffDirective {
  readonly targetHandle: string;
  readonly reason: string;
  readonly briefing: string;
}

export interface LlmStreamTurnRequest {
  readonly config: LlmResolvedConfig;
  readonly agent: AgentRecord;
  readonly availableAgents: readonly AgentRecord[];
  readonly activeSkills: readonly SkillRecord[];
  readonly conversation: readonly LlmChatMessage[];
  readonly subAgentFindings?: readonly LlmSubAgentFinding[] | undefined;
  readonly toolResults?: readonly LlmToolResultSummary[] | undefined;
  readonly externalTools?: readonly LlmToolDefinition[] | undefined;
  readonly allowHandoff: boolean;
  readonly allowSubAgents: boolean;
  readonly hopCount: number;
  readonly stepCount: number;
  readonly visitedHandles: readonly string[];
  readonly signal?: AbortSignal | undefined;
  readonly onTokenDelta: (delta: string) => void;
}

export interface LlmStreamTurnResult {
  readonly text: string;
  readonly tokenCount: number;
  readonly handoff?: LlmHandoffDirective | undefined;
  readonly spawnSubAgents?: readonly LlmSubAgentSpec[] | undefined;
  readonly toolCalls?: readonly LlmToolCallRequest[] | undefined;
}

export interface LlmSubAgentTaskRequest {
  readonly config: LlmResolvedConfig;
  readonly parentAgent: AgentRecord;
  readonly label: string;
  readonly task: string;
  readonly contextSummary: string;
  readonly activeSkills: readonly SkillRecord[];
  readonly signal?: AbortSignal | undefined;
}

export interface LlmSubAgentTaskResult {
  readonly resultText: string;
  readonly tokenCount: number;
  readonly metadata: Readonly<Record<string, unknown>>;
}

/**
 * Domain-owned LLM provider port implemented by both the deterministic zero-network
 * `MockLlmProvider` and the live `VercelAiLlmProvider` (`infrastructure/`).
 */
export interface LlmProviderPort {
  streamAgentTurn(req: LlmStreamTurnRequest): Promise<LlmStreamTurnResult>;
  runSubAgentTask(req: LlmSubAgentTaskRequest): Promise<LlmSubAgentTaskResult>;
}

export const LLM_PROVIDER_PORT_TOKEN = Symbol('AGENT_HQ_LLM_PROVIDER_PORT');
