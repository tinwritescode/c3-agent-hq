import { expect, pageProblems, test } from '../harness';

test('navigates from /notes to /agents, runs Scenario 1 (Research & Note Synthesis), approves HITL Note write, and verifies real C3 Note persistence', async ({
  page,
}) => {
  const problems = pageProblems(page);

  // Create a real C3 Note first to prove /notes C3 Core non-regression and give @researcher real data.
  await page.goto('/notes');
  await page.getByLabel('Title').fill('Q4 Reliability Baseline');
  await page.getByLabel('Body').fill('API p95 latency stays under 40ms on PostgreSQL 16.');
  await page.getByRole('button', { name: 'Save Note' }).click();
  await expect(page.getByRole('heading', { name: 'Q4 Reliability Baseline' })).toBeVisible();

  // Navigate to Agent HQ via the site header link.
  await page.getByRole('link', { name: 'Agent HQ' }).click();
  await expect(page).toHaveURL('/agents');
  await expect(page.getByRole('heading', { name: 'Agent HQ', exact: true })).toBeVisible();
  await expect(page.getByText('Live Agent HQ Floor')).toBeVisible();
  await expect(page.locator('canvas')).toBeVisible();

  // Confirm all 4 seeded specialist Agents and all 3 built-in Connector Stations appear.
  const roster = page.getByRole('region', { name: 'Agent Roster' });
  await expect(roster.getByText('Engineering Lead')).toBeVisible();
  await expect(roster.getByText('Research Analyst')).toBeVisible();
  await expect(roster.getByText('Systems Builder')).toBeVisible();
  await expect(roster.getByText('Architecture Reviewer')).toBeVisible();
  await expect(page.getByText('C3 Workspace').first()).toBeVisible();
  await expect(page.getByText('Ops MCP Server').first()).toBeVisible();
  await expect(page.getByText('Incident Webhook').first()).toBeVisible();

  // Launch Scenario 1 from the one-click Interview Demo Scenarios toolbar.
  await page
    .getByRole('button', { name: 'Run Multi-Agent Research & Note Synthesis' })
    .first()
    .click();

  // Wait for HITL Tool Approval pause on notes_create (banner + Approve button).
  await expect(page.getByText(/Tool Approval pending: notes_create/i)).toBeVisible();
  await page.getByRole('button', { name: 'Approve & run' }).first().click();

  // Wait for run completion and verify synthesized Note confirmation in Mission Chat & Live Trace.
  await expect(page.getByText('Completed', { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/notes_list/i).first()).toBeVisible();
  await expect(page.getByText(/notes_create/i).first()).toBeVisible();

  // Navigate back to /notes and verify the approved synthesized Note persisted in PostgreSQL.
  await page.getByRole('link', { name: 'Notes', exact: true }).click();
  await expect(page).toHaveURL('/notes');
  await expect(page.getByRole('heading', { name: 'Q4 Reliability Baseline' })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Agent HQ Architecture Synthesis' }),
  ).toBeVisible();

  await page.reload();
  await expect(
    page.getByRole('heading', { name: 'Agent HQ Architecture Synthesis' }),
  ).toBeVisible();
  expect(problems).toEqual([]);
});

test('runs Scenario 2 (Parallel Sub-Agent Architecture Audit) with /architecture-review Skill and 3 parallel Sub-Agent spans', async ({
  page,
}) => {
  const problems = pageProblems(page);
  await page.goto('/agents');
  await expect(page.getByText('Live Agent HQ Floor')).toBeVisible();

  await page
    .getByRole('button', { name: 'Run Parallel Sub-Agent Architecture Audit' })
    .first()
    .click();

  // Verify active Skill badge, 3 Sub-Agent spans in Live Trace, and consolidated completion.
  await expect(page.getByText('Active Skills')).toBeVisible();
  await expect(page.getByText('3 spans')).toBeVisible();
  const subAgentTree = page.getByRole('region', { name: 'Sub-Agent Tree' });
  await expect(subAgentTree.getByText('Security & Isolation Worker')).toBeVisible();
  await expect(subAgentTree.getByText('Contract & SSE Resilience Worker')).toBeVisible();
  await expect(subAgentTree.getByText('Runtime & Budget Worker')).toBeVisible();
  await expect(page.getByText('Completed', { exact: true }).first()).toBeVisible();

  // Expand a Sub-Agent span to verify isolated task and rolled-up output.
  await page.getByRole('button', { name: 'Show details' }).first().click();
  await expect(page.getByText('Rolled-up output')).toBeVisible();
  await expect(page.getByText(/Consolidated 3 isolated Sub-Agent reports/i).first()).toBeVisible();

  expect(problems).toEqual([]);
});

test('runs Scenario 3 (Live MCP + Webhook Incident Triage) with loopback Ops MCP diagnostics and Webhook HITL Tool Approval', async ({
  page,
}) => {
  const problems = pageProblems(page);
  await page.goto('/agents');
  await expect(page.getByText('Live Agent HQ Floor')).toBeVisible();

  await page
    .getByRole('button', { name: 'Run Live MCP + Webhook Incident Triage' })
    .first()
    .click();

  // Verify loopback Ops MCP tool step ran and Webhook HITL Tool Approval paused cleanly.
  await expect(page.getByText(/Tool Approval pending: webhook_incident_webhook/i)).toBeVisible();
  await expect(page.getByText('service_health_check').first()).toBeVisible();
  await expect(page.getByText('! Approval').first()).toBeVisible();

  // Approve the loopback Incident Webhook and verify clean completion.
  await page.getByRole('button', { name: 'Approve & run' }).first().click();
  await expect(page.getByText('Completed', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('/incident-triage').first()).toBeVisible();

  expect(problems).toEqual([]);
});

test('persists self-service HQ Config changes across reload (custom Agent, custom Skill, Connector policy, and BYOK LLM settings)', async ({
  page,
}) => {
  const problems = pageProblems(page);
  await page.goto('/agents');
  await expect(page.getByText('Live Agent HQ Floor')).toBeVisible();

  // 1. Hire a custom Agent with visual Pixel Avatar selector, equipped Skill, and allowed Connector.
  await page.getByRole('button', { name: 'New Agent' }).click();
  await page.getByLabel('Handle').fill('sec-ops');
  await page.getByLabel('Name').fill('Security Ops');
  await page.getByLabel('Role').fill('Audits runtime threats and policies.');
  await page.getByRole('radio', { name: 'Architect' }).click();
  await page.getByRole('checkbox', { name: /\/architecture-review/i }).click();
  await page.getByRole('checkbox', { name: /Ops MCP Server/i }).click();
  await page.getByRole('button', { name: 'Create Agent' }).click();

  const roster = page.getByRole('region', { name: 'Agent Roster' });
  await expect(roster.getByText('Security Ops')).toBeVisible();
  await expect(roster.getByText('@sec-ops', { exact: true })).toBeVisible();

  // 2. Author a custom SKILL.md Skill in the Skill Shelf drawer.
  await page.getByRole('button', { name: 'Manage Skills', exact: true }).click();
  const skillDialog = page.getByRole('dialog', { name: 'SKILL.md Skill Shelf' });
  await expect(skillDialog).toBeVisible();
  await skillDialog.getByRole('button', { name: 'New Skill' }).click();
  await skillDialog.getByLabel('Skill handle').fill('release-gate');
  await skillDialog.getByLabel('Skill name').fill('Release Gate');
  await skillDialog.getByLabel('Description').fill('Verifies release gates before deploy.');
  await skillDialog
    .getByLabel('Markdown instructions')
    .fill('# Release Gate\n\n1. Verify migrations and OpenAPI parity.');
  await skillDialog.getByRole('button', { name: 'Create Skill' }).click();
  await expect(skillDialog.getByText('/release-gate').first()).toBeVisible();
  await skillDialog.getByRole('button', { name: 'Close Skill Shelf' }).click();
  await expect(skillDialog).toBeHidden();

  // 3. Test loopback Ops MCP Connector discovery and toggle its approval policy.
  const opsMcpCard = page
    .locator('div.rounded-xl')
    .filter({ hasText: 'Ops MCP Server' })
    .filter({ hasText: 'ops-mcp' })
    .first();
  await opsMcpCard.getByRole('button', { name: 'Test connection' }).click();
  await expect(opsMcpCard.getByText(/Connected \(/i)).toBeVisible();
  await expect(opsMcpCard.getByText('service_health_check')).toBeVisible();
  await expect(opsMcpCard.getByText('Require approval')).toBeVisible();
  await opsMcpCard.getByRole('button', { name: 'Switch to auto' }).click();
  await expect(opsMcpCard.getByText('Auto approve')).toBeVisible();

  // 4. Switch BYOK LLM settings live without restarting the API (never leaks plaintext key).
  await page.getByRole('button', { name: 'HQ Settings' }).click();
  await page.getByLabel('Provider').selectOption('openai_compatible');
  await page.getByLabel('Base URL').fill('https://api.openai.com/v1');
  await page.getByLabel('Model').fill('gpt-4.1-mini');
  await page.getByLabel('BYOK API Key (write-only)').fill('sk-e2e-byok-secret-9999');
  await page.getByRole('button', { name: 'Save model settings' }).click();

  await expect(page.getByText('Stored key: ••••9999')).toBeVisible();
  await expect(page.getByText('OpenAI-compatible').first()).toBeVisible();
  await expect(page.getByText('gpt-4.1-mini').first()).toBeVisible();
  await expect(page.locator('body')).not.toContainText('sk-e2e-byok-secret-9999');

  // 5. Full reload verifies PostgreSQL persistence for Agent, Skill, Connector policy, and LLM settings.
  await page.reload();
  await expect(page.getByText('Live Agent HQ Floor')).toBeVisible();
  await expect(roster.getByText('Security Ops')).toBeVisible();
  await expect(page.getByText('/release-gate').first()).toBeVisible();
  await expect(page.getByText('OpenAI-compatible').first()).toBeVisible();
  await expect(page.getByText('gpt-4.1-mini').first()).toBeVisible();
  await expect(opsMcpCard.getByText('Auto approve')).toBeVisible();
  expect(problems).toEqual([]);
});
