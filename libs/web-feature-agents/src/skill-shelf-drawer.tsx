import type {
  AgentResponseDto,
  ConnectorListResponseDto,
  SkillResponseDto,
} from '@c3/api-contract';
import {
  createSkillMutation,
  deleteSkillMutation,
  equipAgentSkillMutation,
  listAgentsQueryKey,
  listSkillsQueryKey,
  resetSkillMutation,
  unequipAgentSkillMutation,
  updateSkillMutation,
} from '@c3/api-contract/react-query';
import { useApiClient } from '@c3/web-data-access/api-client';
import { m } from '@c3/web-i18n';
import { Alert, AlertDescription, AlertTitle } from '@c3/web-ui/alert';
import { Badge } from '@c3/web-ui/badge';
import { Button } from '@c3/web-ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@c3/web-ui/card';
import { Empty, EmptyDescription, EmptyTitle } from '@c3/web-ui/empty';
import { AlertIcon, FileIcon, PencilIcon, TrashIcon } from '@c3/web-ui/icon';
import { Input } from '@c3/web-ui/input';
import { Label } from '@c3/web-ui/label';
import { Separator } from '@c3/web-ui/separator';
import { Textarea } from '@c3/web-ui/textarea';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useMemo, useState } from 'react';

import { formatAgentHqError, type FormattedAgentHqError } from './agent-hq-error';

type ConnectorItem = ConnectorListResponseDto['items'][number];

export interface SkillShelfDrawerProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly skills: readonly SkillResponseDto[];
  readonly agents: readonly AgentResponseDto[];
  readonly connectors: readonly ConnectorItem[];
  readonly initialSelectedSkillId?: string | undefined;
}

type EditorMode = 'structured' | 'raw';

interface SkillFormState {
  readonly kind: 'create' | 'edit';
  readonly skillId?: string | undefined;
  readonly isStarter: boolean;
  readonly editorMode: EditorMode;
  readonly handle: string;
  readonly name: string;
  readonly description: string;
  readonly connectorsText: string;
  readonly toolsText: string;
  readonly instructions: string;
  readonly rawDocument: string;
}

type RawValidationState =
  | { readonly status: 'valid' }
  | {
      readonly status: 'invalid';
      readonly reason:
        | 'missing_delimiters'
        | 'missing_handle'
        | 'missing_name'
        | 'missing_description'
        | 'missing_body';
    };

const SLUG_RE = /^[a-z][a-z0-9-]{1,31}$/;

function splitCsvList(raw: string): string[] {
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function formatFrontmatterDocument(fields: {
  readonly handle: string;
  readonly name: string;
  readonly description: string;
  readonly connectorsText: string;
  readonly toolsText: string;
  readonly instructions: string;
}): string {
  const connectors = splitCsvList(fields.connectorsText);
  const tools = splitCsvList(fields.toolsText);
  return [
    '---',
    `handle: ${fields.handle.trim() || 'custom-skill'}`,
    `name: ${fields.name.trim() || 'Custom Skill'}`,
    `description: ${fields.description.trim() || 'Reusable SKILL.md workflow.'}`,
    `allowedConnectors: [${connectors.join(', ')}]`,
    `allowedTools: [${tools.join(', ')}]`,
    '---',
    '',
    fields.instructions.trim() || '# Custom Skill',
  ].join('\n');
}

function validateRawSkillMarkdown(raw: string): RawValidationState {
  const normalized = raw.replace(/\r\n/g, '\n').trimStart();
  if (!normalized.startsWith('---')) {
    return { status: 'invalid', reason: 'missing_delimiters' };
  }
  const lines = normalized.split('\n');
  if (lines[0]?.trim() !== '---') {
    return { status: 'invalid', reason: 'missing_delimiters' };
  }
  let closingIndex = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i]?.trim() === '---') {
      closingIndex = i;
      break;
    }
  }
  if (closingIndex === -1) {
    return { status: 'invalid', reason: 'missing_delimiters' };
  }
  const frontmatter = lines.slice(1, closingIndex);
  const body = lines
    .slice(closingIndex + 1)
    .join('\n')
    .trim();

  let handleVal = '';
  let nameVal = '';
  let descVal = '';
  for (const line of frontmatter) {
    const colon = line.indexOf(':');
    if (colon <= 0) {
      continue;
    }
    const key = line.slice(0, colon).trim();
    const val = line
      .slice(colon + 1)
      .trim()
      .replace(/^["']|["']$/g, '');
    if (key === 'handle') {
      handleVal = val.replace(/^\/+/, '').toLowerCase();
    } else if (key === 'name') {
      nameVal = val;
    } else if (key === 'description') {
      descVal = val;
    }
  }

  if (!SLUG_RE.test(handleVal)) {
    return { status: 'invalid', reason: 'missing_handle' };
  }
  if (nameVal.length === 0) {
    return { status: 'invalid', reason: 'missing_name' };
  }
  if (descVal.length === 0) {
    return { status: 'invalid', reason: 'missing_description' };
  }
  if (body.length === 0) {
    return { status: 'invalid', reason: 'missing_body' };
  }
  return { status: 'valid' };
}

function validationMessage(result: RawValidationState): string {
  if (result.status === 'valid') {
    return m.agents_skills_validation_valid();
  }
  switch (result.reason) {
    case 'missing_delimiters':
      return m.agents_skills_validation_missing_delimiters();
    case 'missing_handle':
      return m.agents_skills_validation_missing_handle();
    case 'missing_name':
      return m.agents_skills_validation_missing_name();
    case 'missing_description':
      return m.agents_skills_validation_missing_description();
    case 'missing_body':
      return m.agents_skills_validation_missing_body();
    default: {
      const _exhaustive: never = result.reason;
      return _exhaustive;
    }
  }
}

function formStateFromSkill(
  skill: SkillResponseDto,
  mode: EditorMode = 'structured',
): SkillFormState {
  return {
    kind: 'edit',
    skillId: skill.id,
    isStarter: skill.is_starter,
    editorMode: mode,
    handle: skill.handle,
    name: skill.name,
    description: skill.description,
    connectorsText: skill.allowed_connectors.join(', '),
    toolsText: skill.allowed_tools.join(', '),
    instructions: skill.instructions,
    rawDocument: skill.skill_md,
  };
}

function emptyCreateSkillForm(defaultRawTemplate: string): SkillFormState {
  return {
    kind: 'create',
    isStarter: false,
    editorMode: 'structured',
    handle: '',
    name: '',
    description: '',
    connectorsText: '',
    toolsText: '',
    instructions: '',
    rawDocument: defaultRawTemplate,
  };
}

export default function SkillShelfDrawer({
  open,
  onClose,
  skills,
  agents,
  connectors,
  initialSelectedSkillId,
}: SkillShelfDrawerProps) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const dialogTitleId = useId();
  const handleId = useId();
  const nameId = useId();
  const descId = useId();
  const connectorsId = useId();
  const toolsId = useId();
  const instructionsId = useId();
  const rawMdId = useId();

  const [selectedSkillId, setSelectedSkillId] = useState<string | undefined>(
    initialSelectedSkillId,
  );
  const [formState, setFormState] = useState<SkillFormState | undefined>(undefined);
  const [actionError, setActionError] = useState<FormattedAgentHqError | undefined>(undefined);
  const [resetNotice, setResetNotice] = useState(false);

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape') {
        onClose();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  const activeSkill = useMemo(() => {
    if (selectedSkillId !== undefined) {
      const matched = skills.find((s) => s.id === selectedSkillId);
      if (matched !== undefined) {
        return matched;
      }
    }
    return skills[0];
  }, [skills, selectedSkillId]);

  const rawValidation = useMemo(
    () =>
      formState?.editorMode === 'raw' ? validateRawSkillMarkdown(formState.rawDocument) : undefined,
    [formState],
  );

  const invalidateRegistry = async (): Promise<void> => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: listSkillsQueryKey({ client }) }),
      queryClient.invalidateQueries({ queryKey: listAgentsQueryKey({ client }) }),
    ]);
  };

  const createMutation = useMutation({
    ...createSkillMutation({ client }),
    onSuccess: async (created) => {
      setActionError(undefined);
      setResetNotice(false);
      setSelectedSkillId(created.id);
      setFormState(undefined);
      await invalidateRegistry();
    },
    onError: (err) => {
      setActionError(formatAgentHqError(err));
    },
  });

  const updateMutation = useMutation({
    ...updateSkillMutation({ client }),
    onSuccess: async (updated) => {
      setActionError(undefined);
      setResetNotice(false);
      setSelectedSkillId(updated.id);
      setFormState(undefined);
      await invalidateRegistry();
    },
    onError: (err) => {
      setActionError(formatAgentHqError(err));
    },
  });

  const deleteMutation = useMutation({
    ...deleteSkillMutation({ client }),
    onSuccess: async () => {
      setActionError(undefined);
      setResetNotice(false);
      setSelectedSkillId(undefined);
      setFormState(undefined);
      await invalidateRegistry();
    },
    onError: (err) => {
      setActionError(formatAgentHqError(err));
    },
  });

  const resetMutation = useMutation({
    ...resetSkillMutation({ client }),
    onSuccess: async (restored) => {
      setActionError(undefined);
      setResetNotice(true);
      setSelectedSkillId(restored.id);
      setFormState(undefined);
      await invalidateRegistry();
    },
    onError: (err) => {
      setActionError(formatAgentHqError(err));
    },
  });

  const equipMutation = useMutation({
    ...equipAgentSkillMutation({ client }),
    onSuccess: async () => {
      setActionError(undefined);
      await invalidateRegistry();
    },
    onError: (err) => {
      setActionError(formatAgentHqError(err));
    },
  });

  const unequipMutation = useMutation({
    ...unequipAgentSkillMutation({ client }),
    onSuccess: async () => {
      setActionError(undefined);
      await invalidateRegistry();
    },
    onError: (err) => {
      setActionError(formatAgentHqError(err));
    },
  });

  if (!open) {
    return null;
  }

  const isMutating =
    createMutation.isPending ||
    updateMutation.isPending ||
    deleteMutation.isPending ||
    resetMutation.isPending;

  const isEquipping = equipMutation.isPending || unequipMutation.isPending;

  function toggleConnectorChip(slug: string): void {
    if (formState === undefined) {
      return;
    }
    const existing = splitCsvList(formState.connectorsText);
    const next = existing.includes(slug)
      ? existing.filter((item) => item !== slug)
      : [...existing, slug];
    setFormState({ ...formState, connectorsText: next.join(', ') });
  }

  function switchEditorMode(nextMode: EditorMode): void {
    if (formState === undefined || formState.editorMode === nextMode) {
      return;
    }
    if (nextMode === 'raw') {
      setFormState({
        ...formState,
        editorMode: 'raw',
        rawDocument:
          formState.kind === 'create' && formState.handle.trim() === ''
            ? formState.rawDocument
            : formatFrontmatterDocument(formState),
      });
    } else {
      setFormState({
        ...formState,
        editorMode: 'structured',
      });
    }
  }

  function submitForm(): void {
    if (formState === undefined) {
      return;
    }
    setActionError(undefined);
    setResetNotice(false);

    if (formState.kind === 'create') {
      if (formState.editorMode === 'raw') {
        createMutation.mutate({
          client,
          body: { skill_md: formState.rawDocument },
        });
      } else {
        createMutation.mutate({
          client,
          body: {
            handle: formState.handle.trim(),
            name: formState.name.trim(),
            description: formState.description.trim(),
            instructions: formState.instructions.trim(),
            allowed_connectors: splitCsvList(formState.connectorsText),
            allowed_tools: splitCsvList(formState.toolsText),
          },
        });
      }
      return;
    }

    if (formState.skillId === undefined) {
      return;
    }

    if (formState.editorMode === 'raw') {
      updateMutation.mutate({
        client,
        path: { skillId: formState.skillId },
        body: { skill_md: formState.rawDocument },
      });
    } else {
      updateMutation.mutate({
        client,
        path: { skillId: formState.skillId },
        body: {
          ...(formState.isStarter ? {} : { handle: formState.handle.trim() }),
          name: formState.name.trim(),
          description: formState.description.trim(),
          instructions: formState.instructions.trim(),
          allowed_connectors: splitCsvList(formState.connectorsText),
          allowed_tools: splitCsvList(formState.toolsText),
        },
      });
    }
  }

  return (
    <dialog
      open
      aria-modal="true"
      aria-labelledby={dialogTitleId}
      className="bg-background/80 text-foreground fixed inset-0 z-50 m-0 flex h-full max-h-none w-full max-w-none justify-end border-0 p-0 backdrop-blur-xs"
    >
      <div className="bg-background border-border flex h-full w-full max-w-4xl flex-col overflow-hidden border-l shadow-xl">
        <header className="border-border flex flex-wrap items-start justify-between gap-3 border-b px-6 py-4">
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <FileIcon />
              <h2 id={dialogTitleId} className="text-lg font-semibold tracking-tight">
                {m.agents_skills_drawer_title()}
              </h2>
              <Badge variant="secondary">{m.agents_skills_count({ count: skills.length })}</Badge>
            </div>
            <p className="text-muted-foreground text-xs">{m.agents_skills_drawer_description()}</p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setActionError(undefined);
                setResetNotice(false);
                setFormState(emptyCreateSkillForm(m.agents_skills_form_raw_placeholder()));
              }}
            >
              {m.agents_skills_new_button()}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              {m.agents_skills_drawer_close()}
            </Button>
          </div>
        </header>

        <div className="grid min-h-0 flex-1 overflow-y-auto md:grid-cols-[17rem_minmax(0,1fr)]">
          <aside className="border-border flex flex-col gap-2 border-b p-4 md:border-r md:border-b-0">
            {skills.map((skill) => {
              const selected = formState === undefined && activeSkill?.id === skill.id;
              return (
                <button
                  key={skill.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    setSelectedSkillId(skill.id);
                    setFormState(undefined);
                    setActionError(undefined);
                    setResetNotice(false);
                  }}
                  className={`flex flex-col gap-1.5 rounded-xl border p-3 text-left transition-colors ${
                    selected
                      ? 'bg-accent/60 border-primary/50 text-foreground'
                      : 'border-border/70 hover:bg-muted/40'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-xs font-semibold">
                      /{skill.handle}
                    </span>
                    <Badge variant={skill.is_starter ? 'secondary' : 'outline'}>
                      {skill.is_starter
                        ? m.agents_skills_starter_badge()
                        : m.agents_skills_custom_badge()}
                    </Badge>
                  </div>
                  <span className="truncate text-sm font-medium">{skill.name}</span>
                  <div className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs">
                    <span>
                      {m.agents_skills_tools_count({ count: skill.allowed_tools.length })}
                    </span>
                    <span>·</span>
                    <span>
                      {m.agents_skills_equipped_count({ count: skill.equipped_agent_ids.length })}
                    </span>
                  </div>
                </button>
              );
            })}
          </aside>

          <section className="flex min-w-0 flex-col gap-4 p-6">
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

            {resetNotice ? (
              <Alert>
                <AlertDescription>{m.agents_skills_reset_success()}</AlertDescription>
              </Alert>
            ) : null}

            {formState !== undefined ? (
              <Card>
                <CardHeader className="gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle>
                      {formState.kind === 'create'
                        ? m.agents_skills_form_create_heading()
                        : m.agents_skills_form_edit_heading({ handle: formState.handle })}
                    </CardTitle>
                    <div className="flex items-center gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        variant={formState.editorMode === 'structured' ? 'secondary' : 'ghost'}
                        onClick={() => switchEditorMode('structured')}
                      >
                        {m.agents_skills_mode_structured()}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant={formState.editorMode === 'raw' ? 'secondary' : 'ghost'}
                        onClick={() => switchEditorMode('raw')}
                      >
                        {m.agents_skills_mode_raw_md()}
                      </Button>
                    </div>
                  </div>
                </CardHeader>
                <CardContent>
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      submitForm();
                    }}
                    className="flex flex-col gap-4"
                  >
                    {formState.editorMode === 'structured' ? (
                      <>
                        <div className="grid gap-4 sm:grid-cols-2">
                          <div className="flex flex-col gap-2">
                            <Label htmlFor={handleId}>{m.agents_skills_form_handle_label()}</Label>
                            <Input
                              id={handleId}
                              value={formState.handle}
                              disabled={formState.isStarter}
                              onChange={(e) =>
                                setFormState({ ...formState, handle: e.target.value })
                              }
                              placeholder={m.agents_skills_form_handle_placeholder()}
                              required
                            />
                          </div>
                          <div className="flex flex-col gap-2">
                            <Label htmlFor={nameId}>{m.agents_skills_form_name_label()}</Label>
                            <Input
                              id={nameId}
                              value={formState.name}
                              onChange={(e) => setFormState({ ...formState, name: e.target.value })}
                              placeholder={m.agents_skills_form_name_placeholder()}
                              required
                            />
                          </div>
                        </div>

                        <div className="flex flex-col gap-2">
                          <Label htmlFor={descId}>{m.agents_skills_form_description_label()}</Label>
                          <Input
                            id={descId}
                            value={formState.description}
                            onChange={(e) =>
                              setFormState({ ...formState, description: e.target.value })
                            }
                            placeholder={m.agents_skills_form_description_placeholder()}
                            required
                          />
                        </div>

                        <div className="flex flex-col gap-2">
                          <Label htmlFor={connectorsId}>
                            {m.agents_skills_form_connectors_label()}
                          </Label>
                          <Input
                            id={connectorsId}
                            value={formState.connectorsText}
                            onChange={(e) =>
                              setFormState({ ...formState, connectorsText: e.target.value })
                            }
                            placeholder={m.agents_skills_form_connectors_placeholder()}
                          />
                          {connectors.length > 0 ? (
                            <div className="flex flex-wrap gap-1.5">
                              {connectors.map((connector) => {
                                const selected = splitCsvList(formState.connectorsText).includes(
                                  connector.slug,
                                );
                                return (
                                  <Button
                                    key={connector.id}
                                    type="button"
                                    size="sm"
                                    variant={selected ? 'secondary' : 'outline'}
                                    onClick={() => toggleConnectorChip(connector.slug)}
                                    className="h-6 px-2 font-mono text-xs"
                                  >
                                    {connector.slug}
                                  </Button>
                                );
                              })}
                            </div>
                          ) : null}
                        </div>

                        <div className="flex flex-col gap-2">
                          <Label htmlFor={toolsId}>{m.agents_skills_form_tools_label()}</Label>
                          <Input
                            id={toolsId}
                            value={formState.toolsText}
                            onChange={(e) =>
                              setFormState({ ...formState, toolsText: e.target.value })
                            }
                            placeholder={m.agents_skills_form_tools_placeholder()}
                          />
                        </div>

                        <div className="flex flex-col gap-2">
                          <Label htmlFor={instructionsId}>
                            {m.agents_skills_form_instructions_label()}
                          </Label>
                          <Textarea
                            id={instructionsId}
                            rows={7}
                            value={formState.instructions}
                            onChange={(e) =>
                              setFormState({ ...formState, instructions: e.target.value })
                            }
                            placeholder={m.agents_skills_form_instructions_placeholder()}
                            required
                          />
                        </div>
                      </>
                    ) : (
                      <div className="flex flex-col gap-2.5">
                        <Label htmlFor={rawMdId}>{m.agents_skills_form_raw_label()}</Label>
                        <Textarea
                          id={rawMdId}
                          rows={14}
                          value={formState.rawDocument}
                          onChange={(e) =>
                            setFormState({ ...formState, rawDocument: e.target.value })
                          }
                          placeholder={m.agents_skills_form_raw_placeholder()}
                          className="font-mono text-xs"
                          required
                        />
                        {rawValidation !== undefined ? (
                          <output
                            className={`text-xs ${
                              rawValidation.status === 'valid' ? 'text-success' : 'text-destructive'
                            }`}
                          >
                            {validationMessage(rawValidation)}
                          </output>
                        ) : null}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="submit"
                        disabled={
                          isMutating ||
                          (formState.editorMode === 'raw' && rawValidation?.status === 'invalid')
                        }
                      >
                        {isMutating
                          ? m.agents_form_saving()
                          : formState.kind === 'create'
                            ? m.agents_skills_form_save_create()
                            : m.agents_skills_form_save_update()}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => setFormState(undefined)}
                        disabled={isMutating}
                      >
                        {m.agents_form_cancel()}
                      </Button>
                    </div>
                  </form>
                </CardContent>
              </Card>
            ) : activeSkill === undefined ? (
              <Empty>
                <EmptyTitle>{m.agents_skills_empty_title()}</EmptyTitle>
                <EmptyDescription>{m.agents_skills_empty_description()}</EmptyDescription>
              </Empty>
            ) : (
              <div className="flex flex-col gap-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="secondary" className="font-mono text-xs">
                        /{activeSkill.handle}
                      </Badge>
                      <h3 className="text-lg font-semibold">{activeSkill.name}</h3>
                      <Badge variant={activeSkill.is_starter ? 'outline' : 'secondary'}>
                        {activeSkill.is_starter
                          ? m.agents_skills_starter_badge()
                          : m.agents_skills_custom_badge()}
                      </Badge>
                    </div>
                    <p className="text-muted-foreground text-sm leading-relaxed">
                      {activeSkill.description}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setActionError(undefined);
                        setResetNotice(false);
                        setFormState(formStateFromSkill(activeSkill, 'structured'));
                      }}
                    >
                      <PencilIcon />
                      {m.agents_skills_edit_button()}
                    </Button>
                    {activeSkill.is_starter ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={isMutating}
                        onClick={() =>
                          resetMutation.mutate({
                            client,
                            path: { skillId: activeSkill.id },
                          })
                        }
                      >
                        {resetMutation.isPending
                          ? m.agents_skills_resetting_button()
                          : m.agents_skills_reset_button()}
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        disabled={isMutating}
                        onClick={() =>
                          deleteMutation.mutate({
                            client,
                            path: { skillId: activeSkill.id },
                          })
                        }
                      >
                        <TrashIcon />
                        {m.agents_skills_delete_button()}
                      </Button>
                    )}
                  </div>
                </div>

                {activeSkill.is_starter ? (
                  <p className="text-muted-foreground text-xs">
                    {m.agents_skills_starter_protected_hint()}
                  </p>
                ) : null}

                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="border-border/70 flex flex-col gap-1.5 rounded-xl border p-3">
                    <span className="text-muted-foreground text-xs font-medium">
                      {m.agents_skills_allowed_connectors_label()}
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {activeSkill.allowed_connectors.length > 0 ? (
                        activeSkill.allowed_connectors.map((slug) => (
                          <Badge key={slug} variant="outline" className="font-mono text-xs">
                            {slug}
                          </Badge>
                        ))
                      ) : (
                        <span className="text-muted-foreground text-xs">
                          {m.agents_skills_no_connectors()}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="border-border/70 flex flex-col gap-1.5 rounded-xl border p-3">
                    <span className="text-muted-foreground text-xs font-medium">
                      {m.agents_skills_allowed_tools_label()}
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {activeSkill.allowed_tools.length > 0 ? (
                        activeSkill.allowed_tools.map((toolName) => (
                          <Badge key={toolName} variant="secondary" className="font-mono text-xs">
                            {toolName}
                          </Badge>
                        ))
                      ) : (
                        <span className="text-muted-foreground text-xs">
                          {m.agents_skills_no_tools()}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <Separator />

                <div className="flex flex-col gap-2.5">
                  <div>
                    <h4 className="text-sm font-semibold">{m.agents_skills_equip_heading()}</h4>
                    <p className="text-muted-foreground text-xs">
                      {m.agents_skills_equip_description()}
                    </p>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {agents.map((agent) => {
                      const isEquipped =
                        activeSkill.equipped_agent_ids.includes(agent.id) ||
                        agent.skill_ids.includes(activeSkill.id);
                      return (
                        <button
                          key={agent.id}
                          type="button"
                          aria-pressed={isEquipped}
                          disabled={isEquipping}
                          onClick={() => {
                            if (isEquipped) {
                              unequipMutation.mutate({
                                client,
                                path: { agentId: agent.id, skillId: activeSkill.id },
                              });
                            } else {
                              equipMutation.mutate({
                                client,
                                path: { agentId: agent.id, skillId: activeSkill.id },
                              });
                            }
                          }}
                          className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-colors ${
                            isEquipped
                              ? 'bg-primary/10 border-primary/40 text-foreground'
                              : 'border-border/70 hover:bg-muted/40'
                          }`}
                        >
                          <div className="min-w-0">
                            <p className="truncate font-mono font-semibold">@{agent.handle}</p>
                            <p className="text-muted-foreground truncate">{agent.name}</p>
                          </div>
                          <Badge variant={isEquipped ? 'default' : 'outline'}>
                            {isEquipped
                              ? m.agents_skills_equipped_badge()
                              : m.agents_skills_unequipped_badge()}
                          </Badge>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <Separator />

                <div className="flex flex-col gap-2">
                  <h4 className="text-sm font-semibold">{m.agents_skills_preview_heading()}</h4>
                  <pre className="bg-muted/40 border-border/70 max-h-64 overflow-auto rounded-xl border p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap">
                    {activeSkill.skill_md}
                  </pre>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </dialog>
  );
}
