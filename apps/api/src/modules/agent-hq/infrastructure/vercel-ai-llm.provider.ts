import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { Injectable } from '@nestjs/common';
import {
  generateText,
  jsonSchema,
  type ModelMessage,
  streamText,
  tool,
  type ToolSet,
  zodSchema,
} from 'ai';
import { z } from 'zod';

import type {
  LlmHandoffDirective,
  LlmProviderPort,
  LlmStreamTurnRequest,
  LlmStreamTurnResult,
  LlmSubAgentSpec,
  LlmSubAgentTaskRequest,
  LlmSubAgentTaskResult,
  LlmToolCallRequest,
} from '../domain/llm-provider.port';
import { MockLlmProvider } from '../domain/mock-llm.provider';
import { buildSkillPromptSection } from '../domain/skill-document';
import { assertSsrfSafeUrl, type SsrfGuardOptions } from '../domain/ssrf-guard';

const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';

const handoffToolInputSchema = z.object({
  target_handle: z
    .string()
    .min(2)
    .max(32)
    .describe('The @handle of the specialist Agent to hand off to (without leading @).'),
  reason: z.string().min(1).max(300).describe('Brief reason for handing off to this specialist.'),
  briefing: z
    .string()
    .min(1)
    .max(1000)
    .describe('Focused instructions or context for the receiving specialist Agent.'),
});

const spawnSubAgentsToolInputSchema = z.object({
  tasks: z
    .array(
      z.object({
        label: z.string().min(1).max(80).describe('Short display label for the Sub-Agent.'),
        task: z.string().min(1).max(1000).describe('Isolated verification or analysis task.'),
      }),
    )
    .min(1)
    .max(3)
    .describe('Up to 3 independent parallel Sub-Agent tasks to execute concurrently.'),
});

const recordUnknownSchema = z.record(z.string(), z.unknown());

function buildAgentSystemPrompt(req: LlmStreamTurnRequest): string {
  const teammateList = req.availableAgents
    .filter((a) => a.id !== req.agent.id)
    .map((a) => `- @${a.handle} (${a.name}): ${a.role}`)
    .join('\n');

  const skillSection =
    req.activeSkills.length > 0 ? `\n${buildSkillPromptSection(req.activeSkills)}` : '';

  const subAgentSection =
    req.subAgentFindings !== undefined && req.subAgentFindings.length > 0
      ? [
          '',
          'Parallel Sub-Agent findings rolled back to you for synthesis:',
          ...req.subAgentFindings.map(
            (finding) => `- [${finding.label} | ${finding.status}]: ${finding.resultText}`,
          ),
        ].join('\n')
      : '';

  const toolResultsSection =
    req.toolResults !== undefined && req.toolResults.length > 0
      ? [
          '',
          'Connector tool results returned during this turn:',
          ...req.toolResults.map(
            (result) =>
              `- [${result.connectorSlug}.${result.toolName} | ${result.status}]: ${result.summary}\n  ${JSON.stringify(result.output).slice(0, 800)}`,
          ),
        ].join('\n')
      : '';

  return [
    `You are @${req.agent.handle} (${req.agent.name}) in C3 Agent HQ.`,
    `Role: ${req.agent.role}`,
    req.agent.instructions.trim() !== '' ? `Instructions:\n${req.agent.instructions}` : '',
    teammateList !== ''
      ? `\nAvailable specialist teammates (delegate via handoff_to_agent or @mention):\n${teammateList}`
      : '',
    req.allowSubAgents
      ? '\nWhen a mission benefits from 2-3 independent parallel checks, call spawn_subagents.'
      : '',
    skillSection,
    subAgentSection,
    toolResultsSection,
  ]
    .filter((section) => section.trim() !== '')
    .join('\n');
}

function toModelMessages(req: LlmStreamTurnRequest): ModelMessage[] {
  const messages: ModelMessage[] = req.conversation.map((msg) => ({
    role: msg.role,
    content: msg.content,
  }));
  if (messages.length === 0) {
    messages.push({ role: 'user', content: 'Please introduce your role and await instructions.' });
  }
  return messages;
}

/**
 * Dual LLM provider adapter bridging domain `LlmProviderPort` to:
 * - Deterministic zero-network `MockLlmProvider` when Owner/default provider is `mock`
 * - Live Vercel AI SDK (`@ai-sdk/openai-compatible` + `streamText`) when `openai_compatible`.
 */
@Injectable()
export class VercelAiLlmProvider implements LlmProviderPort {
  private readonly mockProvider: MockLlmProvider;
  private readonly ssrfOptions: SsrfGuardOptions;

  constructor(mockProvider?: MockLlmProvider, ssrfOptions?: SsrfGuardOptions) {
    this.mockProvider = mockProvider ?? new MockLlmProvider();
    this.ssrfOptions = ssrfOptions ?? { allowLoopback: false };
  }

  async streamAgentTurn(req: LlmStreamTurnRequest): Promise<LlmStreamTurnResult> {
    if (req.config.provider === 'mock') {
      return this.mockProvider.streamAgentTurn(req);
    }

    const baseURL =
      req.config.baseUrl.trim() !== '' ? req.config.baseUrl.trim() : DEFAULT_OPENAI_BASE_URL;
    await assertSsrfSafeUrl(baseURL, this.ssrfOptions);
    const provider = createOpenAICompatible({
      name: 'c3-agent-hq',
      baseURL,
      ...(req.config.apiKey.trim() !== '' ? { apiKey: req.config.apiKey.trim() } : {}),
    });

    const tools: ToolSet = {};
    if (req.allowHandoff) {
      tools['handoff_to_agent'] = tool({
        description:
          'Hand off the current mission turn to another specialist Agent in C3 Agent HQ.',
        inputSchema: zodSchema(handoffToolInputSchema),
      });
    }
    if (req.allowSubAgents) {
      tools['spawn_subagents'] = tool({
        description:
          'Spawn 1 to 3 isolated parallel Sub-Agents to investigate sub-tasks concurrently and return findings for synthesis.',
        inputSchema: zodSchema(spawnSubAgentsToolInputSchema),
      });
    }
    if (req.externalTools !== undefined) {
      for (const ext of req.externalTools) {
        tools[ext.name] = tool({
          description: ext.description,
          inputSchema: jsonSchema({
            type: 'object',
            ...ext.parametersSchema,
          }),
        });
      }
    }

    const result = streamText({
      model: provider.chatModel(req.config.model),
      instructions: buildAgentSystemPrompt(req),
      messages: toModelMessages(req),
      ...(Object.keys(tools).length > 0 ? { tools } : {}),
      ...(req.signal !== undefined ? { abortSignal: req.signal } : {}),
    });

    let accumulatedText = '';
    let handoff: LlmHandoffDirective | undefined;
    let spawnSubAgents: readonly LlmSubAgentSpec[] | undefined;
    const toolCalls: LlmToolCallRequest[] = [];

    for await (const part of result.stream) {
      if (part.type === 'text-delta') {
        accumulatedText += part.text;
        req.onTokenDelta(part.text);
      } else if (part.type === 'tool-call') {
        if (part.toolName === 'handoff_to_agent') {
          const parsed = handoffToolInputSchema.safeParse(part.input);
          if (parsed.success) {
            handoff = {
              targetHandle: parsed.data.target_handle,
              reason: parsed.data.reason,
              briefing: parsed.data.briefing,
            };
          }
        } else if (part.toolName === 'spawn_subagents') {
          const parsed = spawnSubAgentsToolInputSchema.safeParse(part.input);
          if (parsed.success) {
            spawnSubAgents = parsed.data.tasks;
          }
        } else {
          const parsedArgs = recordUnknownSchema.safeParse(part.input);
          toolCalls.push({
            toolName: part.toolName,
            args: parsedArgs.success ? parsedArgs.data : {},
          });
        }
      }
    }

    const usage = await result.usage;
    const totalTokens = usage.totalTokens ?? (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);

    const text =
      accumulatedText.trim() !== ''
        ? accumulatedText
        : handoff !== undefined
          ? `Handing off to @${handoff.targetHandle}: ${handoff.reason}`
          : spawnSubAgents !== undefined
            ? `Launching ${spawnSubAgents.length} parallel Sub-Agents to gather findings.`
            : '';

    return {
      text,
      tokenCount: Math.max(0, totalTokens),
      handoff,
      spawnSubAgents,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
    };
  }

  async runSubAgentTask(req: LlmSubAgentTaskRequest): Promise<LlmSubAgentTaskResult> {
    if (req.config.provider === 'mock') {
      return this.mockProvider.runSubAgentTask(req);
    }

    const baseURL =
      req.config.baseUrl.trim() !== '' ? req.config.baseUrl.trim() : DEFAULT_OPENAI_BASE_URL;
    await assertSsrfSafeUrl(baseURL, this.ssrfOptions);
    const provider = createOpenAICompatible({
      name: 'c3-agent-hq-subagent',
      baseURL,
      ...(req.config.apiKey.trim() !== '' ? { apiKey: req.config.apiKey.trim() } : {}),
    });

    const skillNote = buildSkillPromptSection(req.activeSkills);

    const result = await generateText({
      model: provider.chatModel(req.config.model),
      instructions: [
        `You are an ephemeral isolated Sub-Agent ("${req.label}") spawned by @${req.parentAgent.handle}.`,
        'Work only from the task and brief context provided. Return a concise, structured finding in 2-4 sentences.',
        skillNote,
      ]
        .filter((line) => line !== '')
        .join('\n'),
      prompt: `Mission context: ${req.contextSummary}\n\nAssigned sub-task: ${req.task}`,
      ...(req.signal !== undefined ? { abortSignal: req.signal } : {}),
    });

    const totalTokens =
      result.usage.totalTokens ??
      (result.usage.inputTokens ?? 0) + (result.usage.outputTokens ?? 0);

    return {
      resultText: result.text.trim(),
      tokenCount: Math.max(0, totalTokens),
      metadata: {
        provider: 'openai_compatible',
        model: req.config.model,
        isolated_context: true,
      },
    };
  }
}
