import { m } from '@c3/web-i18n';

export type DemoScenarioId =
  | 'research-note-synthesis'
  | 'parallel-architecture-audit'
  | 'mcp-webhook-incident-triage';

export interface DemoScenario {
  readonly id: DemoScenarioId;
  readonly badge: string;
  readonly title: string;
  readonly summary: string;
  readonly prompt: string;
}

/**
 * Returns the 3 one-click Interview Demo Scenarios localized for the current render locale.
 * Always called inside render or click handlers to satisfy `c3/locale-at-render`.
 */
export function getDemoScenarios(): readonly DemoScenario[] {
  return [
    {
      id: 'research-note-synthesis',
      badge: m.agents_demo_s1_badge(),
      title: m.agents_demo_s1_title(),
      summary: m.agents_demo_s1_summary(),
      prompt: m.agents_demo_s1_prompt(),
    },
    {
      id: 'parallel-architecture-audit',
      badge: m.agents_demo_s2_badge(),
      title: m.agents_demo_s2_title(),
      summary: m.agents_demo_s2_summary(),
      prompt: m.agents_demo_s2_prompt(),
    },
    {
      id: 'mcp-webhook-incident-triage',
      badge: m.agents_demo_s3_badge(),
      title: m.agents_demo_s3_title(),
      summary: m.agents_demo_s3_summary(),
      prompt: m.agents_demo_s3_prompt(),
    },
  ];
}
