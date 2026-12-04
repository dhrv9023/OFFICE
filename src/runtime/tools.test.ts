import { describe, expect, it } from 'vitest';
import { AGENT_APPROVAL_FLOOR, defaultGrants } from '@/domain/rules/access';
import { USER_ACTOR } from '@/domain/types';
import { DEPT, EMP } from '@/test/factories';
import { createHarness, unwrap } from '@/test/harness';
import { PLAN_TOOL_NAMES, resolveTool, toolsFor, TOOL_REGISTRY } from './tools';
import { validateArguments } from './toolSchema';

/* Phase 2.4: the tool registry, argument validation, and the approval floor. */

describe('tool registry', () => {
  it('is the only source of tools: unknown names resolve to nothing', () => {
    expect(resolveTool('list_projects')?.category).toBe('read');
    expect(resolveTool('drop_database')).toBeUndefined();
    expect(resolveTool('LIST_PROJECTS')).toBeUndefined();
    const names = TOOL_REGISTRY.map((tool) => tool.definition.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('declares, for every tool, its permission, risk, approval rule and whether it changes data', () => {
    for (const tool of TOOL_REGISTRY) {
      const name = tool.definition.name;
      if (tool.category === 'plan') {
        expect([name, tool.permission, tool.changesBusinessState]).toEqual([name, null, false]);
        continue;
      }
      expect(tool.permission, name).not.toBeNull();
      expect(tool.changesBusinessState, name).toBe(tool.category === 'action');
      expect(tool.risk, name).toBe(tool.category === 'action' ? 'business' : 'low');
      expect(tool.approval, name).toBe(tool.category === 'read' ? 'never' : tool.approval);
      expect(tool.definition.parameters.type, name).toBe('object');
    }
    expect([...PLAN_TOOL_NAMES].sort()).toEqual(
      TOOL_REGISTRY.filter((tool) => tool.category === 'plan')
        .map((tool) => tool.definition.name)
        .sort(),
    );
  });

  it('offers only what the employee holds, and planning tools only on assignments', () => {
    const names = (planning: boolean) =>
      toolsFor(['task.read:own', 'task.change_status:own'], { planning }).map((tool) => tool.name);
    expect(names(false)).toEqual([
      'read_my_tasks',
      'read_task',
      'read_task_dependencies',
      'propose_change_task_status',
    ]);
    expect(names(true)).toEqual([...PLAN_TOOL_NAMES, ...names(false)]);
  });

  it('matches the approval floor: every "always" tool really waits for the founder', () => {
    const h = createHarness();
    const project = unwrap(h.commands.createProject(USER_ACTOR, { name: 'Site' })).id;
    const task = unwrap(
      h.commands.createTask(USER_ACTOR, {
        projectId: project,
        departmentId: DEPT.management,
        title: 'T',
      }),
    ).id;
    // Alex's grants ask for no approval at all: only the floor can require it.
    unwrap(
      h.commands.updateAccessProfile(USER_ACTOR, {
        employeeId: EMP.alex,
        status: 'active',
        grants: defaultGrants({ departmentId: DEPT.management }).map((grant) => ({
          ...grant,
          requiresApproval: false,
        })),
      }),
    );
    const alex = h.gatewayFor(EMP.alex);
    const inputs: Record<string, unknown> = {
      createTask: { projectId: project, departmentId: DEPT.management, title: 'New' },
      assignTask: { taskId: task, assigneeId: EMP.alex },
      updateProject: { projectId: project, patch: { description: 'Changed' } },
    };
    for (const tool of TOOL_REGISTRY) {
      if (tool.category !== 'action' || tool.approval !== 'always') continue;
      const input = inputs[tool.action];
      if (!input) continue; // deleteTask: always-approval since Phase 1.8 (tested there)
      const outcome = unwrap(
        alex.request({ type: tool.action, input }, { requestId: tool.action }),
      );
      expect(outcome.execution.status, tool.action).toBe('awaiting_approval');
    }
    // Closing a task is under the floor; an ordinary move follows the founder's settings.
    expect(
      unwrap(
        alex.request(
          { type: 'changeTaskStatus', input: { taskId: task, status: 'cancelled', reason: 'x' } },
          { requestId: 'close' },
        ),
      ).execution.status,
    ).toBe('awaiting_approval');
    expect(
      unwrap(
        alex.request(
          {
            type: 'changeTaskStatus',
            input: { taskId: task, status: 'blocked', reason: 'Waiting.' },
          },
          { requestId: 'block' },
        ),
      ).execution.status,
    ).toBe('succeeded');
    expect(Object.keys(AGENT_APPROVAL_FLOOR).sort()).toEqual(
      ['assignTask', 'closeTask', 'createTask', 'updateProject'].sort(),
    );
  });

  it('never lets approval stand in for a missing permission', () => {
    const h = createHarness();
    const project = unwrap(h.commands.createProject(USER_ACTOR, { name: 'Site' })).id;
    unwrap(
      h.commands.updateAccessProfile(USER_ACTOR, {
        employeeId: EMP.ryan,
        status: 'active',
        grants: defaultGrants({ departmentId: DEPT.frontend }).filter(
          (grant) => grant.permission !== 'task.create',
        ),
      }),
    );
    const outcome = unwrap(
      h.gatewayFor(EMP.ryan).request(
        {
          type: 'createTask',
          input: { projectId: project, departmentId: DEPT.frontend, title: 'Sneaky' },
        },
        { requestId: 'sneaky' },
      ),
    );
    expect(outcome.execution.status).toBe('denied');
    expect(h.state().approvals).toHaveLength(0);
  });
});

describe('argument validation', () => {
  const schema = (name: string) => {
    const tool = resolveTool(name);
    if (!tool) throw new Error(name);
    return tool.definition.parameters;
  };

  it('accepts well-formed arguments', () => {
    expect(
      validateArguments(schema('propose_create_task'), {
        projectId: 'prj_1',
        departmentId: 'dept_qa',
        title: 'Test',
        assigneeId: null,
        explanation: 'Needed.',
      }),
    ).toEqual([]);
    expect(validateArguments(schema('list_projects'), {})).toEqual([]);
  });

  it('refuses unknown keys, missing required keys, wrong types, bad enums and bad nulls', () => {
    const problems = validateArguments(schema('propose_create_task'), {
      projectId: 7,
      title: 'x',
      priority: 'urgent',
      deadline: null,
      departmentId: null,
      colour: 'red',
    });
    expect(problems.join('\n')).toMatch(/colour is not an argument/);
    expect(problems.join('\n')).toMatch(/explanation is required/);
    expect(problems.join('\n')).toMatch(/projectId must be text/);
    expect(problems.join('\n')).toMatch(/priority must be one of/);
    expect(problems.join('\n')).toMatch(/departmentId must not be null/);
    expect(problems.join('\n')).not.toMatch(/deadline/); // nullable
    expect(validateArguments(schema('list_projects'), 'everything')).toEqual([
      'arguments must be an object.',
    ]);
  });

  it('checks nested plans: lists of steps with their own required fields', () => {
    const problems = validateArguments(schema('submit_plan'), {
      objective: 'Go.',
      steps: [{ id: 's1', tools: 'list_projects' }],
    });
    expect(problems).toEqual([
      'arguments.steps[0].title is required.',
      'arguments.steps[0].tools must be a list.',
    ]);
  });
});
