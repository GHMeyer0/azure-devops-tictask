import { beforeEach, describe, expect, it, vi } from "vitest";

// REST client of the work items in memory: Scrum, where Bug and Task have Remaining Work but no
// Completed Work nor Original Estimate, and Agile, where the Bug has all three.

const FIELDS: Record<string, string[]> = {
  "Scrum/Bug": ["System.Title", "System.State", "Microsoft.VSTS.Scheduling.RemainingWork"],
  "Agile/Bug": ["System.Title", "System.State", "Microsoft.VSTS.Scheduling.RemainingWork", "Microsoft.VSTS.Scheduling.CompletedWork", "Microsoft.VSTS.Scheduling.OriginalEstimate"],
};
const fields = new Map<number, Record<string, unknown>>();
const patches: { id: number; ops: { path: string; value: unknown }[] }[] = [];
const queries: string[] = [];

vi.mock("../src/common/sdk", () => ({
  witClient: () => ({
    getWorkItemTypeFieldsWithReferences: async (project: string, type: string) => {
      const list = FIELDS[`${project}/${type}`];
      if (!list) throw new Error("unknown type");
      return list.map((referenceName) => ({ referenceName }));
    },
    getWorkItem: async (id: number) => ({ id, fields: { ...fields.get(id) } }),
    updateWorkItem: async (ops: { path: string; value: unknown }[], id: number) => {
      patches.push({ id, ops });
      const f = { ...fields.get(id) };
      for (const op of ops) if (op.path.startsWith("/fields/")) f[op.path.slice(8)] = op.value;
      f["System.Rev"] = Number(f["System.Rev"] ?? 0) + 1;
      fields.set(id, f);
      return { id, fields: f };
    },
    queryByWiql: async (q: { query: string }) => (queries.push(q.query), { workItems: [] }),
  }),
}));
vi.mock("azure-devops-extension-api/WorkItemTracking", () => ({ WorkItemExpand: { Relations: 1 }, WorkItemTypeFieldsExpandLevel: { AllowedValues: 1 } }));
vi.mock("../src/common/demo", () => ({ demoActive: () => false, demoScan: () => undefined }));

const { applyWithRetry, myTasksInStates, searchTasks } = await import("../src/common/wit/witService");

const bug = (project: string) => ({
  "System.WorkItemType": "Bug",
  "System.TeamProject": project,
  "System.State": "Active",
  "System.Title": "Erro",
  "System.Rev": 3,
  "Microsoft.VSTS.Scheduling.RemainingWork": 3,
});

beforeEach(() => {
  fields.clear();
  patches.length = 0;
  queries.length = 0;
});

describe("saving hours on a type without some of the hour fields", () => {
  it("leaves out Completed and Original Estimate of a Scrum Bug and keeps Remaining", async () => {
    fields.set(1, bug("Scrum"));
    await applyWithRetry(1, () => ({ completed: 1, remaining: 2, original: 3, state: "Resolved" }));
    expect(patches[0].ops.map((o) => o.path)).toEqual(["/rev", "/fields/Microsoft.VSTS.Scheduling.RemainingWork", "/fields/System.State"]);
    expect(fields.get(1)!["Microsoft.VSTS.Scheduling.RemainingWork"]).toBe(2);
  });

  it("writes all of them on an Agile Bug", async () => {
    fields.set(2, bug("Agile"));
    await applyWithRetry(2, () => ({ completed: 1, remaining: 2, original: 3 }));
    expect(patches[0].ops.map((o) => o.path)).toContain("/fields/Microsoft.VSTS.Scheduling.CompletedWork");
    expect(patches[0].ops.map((o) => o.path)).toContain("/fields/Microsoft.VSTS.Scheduling.OriginalEstimate");
  });

  it("does not save when only fields the type lacks changed", async () => {
    fields.set(3, bug("Scrum"));
    await applyWithRetry(3, () => ({ completed: 1 }));
    expect(patches).toEqual([]);
  });

  it("keeps every field when the type's fields cannot be read", async () => {
    fields.set(4, bug("Fora do ar"));
    await applyWithRetry(4, () => ({ completed: 1 }));
    expect(patches[0].ops.map((o) => o.path)).toContain("/fields/Microsoft.VSTS.Scheduling.CompletedWork");
  });
});

describe("task lists with Bug logged on as a task", () => {
  it("query Task and Bug", async () => {
    await searchTasks("Agile", ["Task", "Bug"], ["Closed", "Resolved"], "");
    await myTasksInStates(null, ["Task", "Bug"], ["Active"]);
    expect(queries[0]).toContain("[System.WorkItemType] IN ('Task','Bug')");
    expect(queries[0]).toContain("NOT IN ('Closed','Resolved')");
    expect(queries[1]).toContain("[System.WorkItemType] IN ('Task','Bug')");
  });

  it("query only the task type by default", async () => {
    await searchTasks("Agile", ["Task"], ["Closed"], "");
    expect(queries[0]).toContain("[System.WorkItemType] = 'Task'");
  });
});
