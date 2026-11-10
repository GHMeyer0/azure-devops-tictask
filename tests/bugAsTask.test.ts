import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Ctx } from "../src/common/actions";
import { DEFAULT_SETTINGS, mergeSettings, notOpenStates, parentTypesOf, taskTypesOf } from "../src/common/domain/settings";
import type { ActiveTimer, Settings, TaskInfo, TimeEntry } from "../src/common/domain/types";
import type { FieldChanges } from "../src/common/wit/witService";

// A team that manages bugs with tasks: the Bug is a child of the User Story and has no task under
// it, so the hours go on the Bug itself ("Também apontar direto em: Bug"). Agile process: the Bug
// has New / Active / Resolved / Closed (no Stopped). Entries, timer and work items live in memory.

const PROJECT = { id: "p1", name: "Contoso" };
const cat = (name: string, category: string) => ({ name, category });
const STATES: Record<string, { name: string; category: string }[]> = {
  Task: [cat("New", "Proposed"), cat("Active", "InProgress"), cat("Stopped", "InProgress"), cat("Closed", "Completed"), cat("Removed", "Removed")],
  Bug: [cat("New", "Proposed"), cat("Active", "InProgress"), cat("Resolved", "Resolved"), cat("Closed", "Completed")],
  "User Story": [cat("New", "Proposed"), cat("Active", "InProgress"), cat("Resolved", "Resolved"), cat("Closed", "Completed")],
};

const store = new Map<string, Map<string, TimeEntry>>();
const items = new Map<number, TaskInfo>();
const writes: { id: number; changes: FieldChanges }[] = [];
const dialogs: { kind: string; children?: TaskInfo[] }[] = [];
let timerDoc: ActiveTimer | null = null;

vi.mock("../src/common/sdk", () => ({
  getDataManager: async () => ({
    getDocuments: async (c: string) => {
      const docs = store.get(c);
      if (!docs) throw Object.assign(new Error("DocumentCollectionDoesNotExistException"), { status: 404 });
      return [...docs.values()];
    },
    setDocument: async (c: string, doc: TimeEntry) => {
      if (!store.has(c)) store.set(c, new Map());
      store.get(c)!.set(doc.id, doc);
      return doc;
    },
    deleteDocument: async (c: string, id: string) => void store.get(c)?.delete(id),
    getValue: async () => null,
  }),
  messageDialog: async () => undefined,
  confirmDialog: async () => true,
  toast: async () => undefined,
}));
vi.mock("azure-devops-extension-sdk", () => ({}));
vi.mock("azure-devops-extension-api", () => ({ getClient: () => ({}) }));
vi.mock("azure-devops-extension-api/WorkItemTracking", () => ({ WorkItemTrackingServiceIds: { WorkItemFormService: "form" } }));
vi.mock("../src/common/data/projects", () => ({
  listProjects: async () => [PROJECT],
  findProject: async () => PROJECT,
}));
vi.mock("../src/common/wit/witService", () => ({
  applyWithRetry: async () => undefined,
  getWorkItem: async (id: number) => structuredClone(items.get(id)!),
  getChildren: async (id: number) => [...items.values()].filter((t) => t.parentId === id).sort((a, b) => a.id - b.id).map((t) => structuredClone(t)),
  titlesOf: async (ids: number[]) => new Map(ids.map((id) => [id, items.get(id)?.title ?? ""])),
  workItemTypeStates: async (_p: string, type: string) => (STATES[type] ?? []).map((s) => s.name),
  workItemTypeStateInfo: async (_p: string, type: string) => STATES[type] ?? [],
}));
vi.mock("../src/common/data/timerRepo", () => ({
  readTimerDoc: async () => timerDoc,
  timerOf: (doc: ActiveTimer | null) => doc,
  isOlder: () => false,
  getTimer: async () => timerDoc,
  saveTimer: async (t: ActiveTimer) => (timerDoc = t),
  clearTimer: async () => void (timerDoc = null),
}));
vi.mock("../src/common/data/presenceRepo", () => ({ listPresence: async () => [], publishPaused: async () => undefined }));
vi.mock("../src/common/dialogs", () => ({
  openDialog: async (_title: string, request: { kind: string; children?: TaskInfo[] }) => void dialogs.push(request),
}));

const { createEntry, isTask, pauseTimer, startOnParent, startTimer } = await import("../src/common/actions");
const { forgetRecentWrites } = await import("../src/common/data/entriesRepo");

const user = { id: "u1", displayName: "Pessoa", email: "p@x.com" };
const BUG_AS_TASK: Settings = { ...structuredClone(DEFAULT_SETTINGS), taskTypes: ["Task", "Bug"] };

function ctxWith(settings: Settings): Ctx {
  return {
    projectId: PROJECT.id,
    projectName: PROJECT.name,
    user,
    settings: structuredClone(settings),
    writer: {
      apply: async (id, compute) => {
        const before = structuredClone(items.get(id)!);
        const changes = compute(before);
        if (!changes) return { before, after: before };
        writes.push({ id, changes });
        const { history: _h, description: _d, ...fields } = changes;
        const after = { ...before, ...fields } as TaskInfo;
        items.set(id, after);
        return { before, after };
      },
    },
  };
}

const live = (c: string) => [...(store.get(c)?.values() ?? [])].filter((e) => !e.deleted);
const draft = (minutes: number) => ({ date: "2026-11-10", startTime: "09:00", endTime: "10:00", minutes, segments: [], activity: "Desenvolvimento", comment: "" });
const assigned = { displayName: user.displayName, email: user.email, id: user.id };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-10T15:00:00"));
  forgetRecentWrites();
  store.clear();
  items.clear();
  writes.length = 0;
  dialogs.length = 0;
  timerDoc = null;
  // User Story #100 (New) with Bug #200 (New, 3h) and Task #11 (New, 4h) as children.
  items.set(100, { id: 100, title: "História", type: "User Story", state: "New", original: null, remaining: null, completed: null, project: PROJECT.name });
  items.set(200, { id: 200, title: "Erro no cálculo", type: "Bug", state: "New", parentId: 100, original: 3, remaining: 3, completed: null, assignedTo: assigned, project: PROJECT.name });
  items.set(11, { id: 11, title: "Desenvolvimento", type: "Task", state: "New", parentId: 100, original: 4, remaining: 4, completed: null, assignedTo: assigned, project: PROJECT.name });
});
afterEach(() => vi.useRealTimers());

describe("settings: types logged on as tasks", () => {
  it("keep only the task type in documents saved before 0.12", () => {
    expect(mergeSettings({ taskType: "Tarefa" }).taskTypes).toEqual(["Tarefa"]);
    expect(taskTypesOf(mergeSettings({}))).toEqual(["Task"]);
  });

  it("take the Bug out of the WI pai types and close lists at Resolved", () => {
    expect(taskTypesOf(BUG_AS_TASK)).toEqual(["Task", "Bug"]);
    expect(parentTypesOf(BUG_AS_TASK)).not.toContain("Bug");
    expect(parentTypesOf(DEFAULT_SETTINGS)).toContain("Bug");
    expect(notOpenStates(BUG_AS_TASK)).toContain("Resolved");
    expect(notOpenStates(DEFAULT_SETTINGS)).not.toContain("Resolved");
  });
});

describe("Bug as a child of the User Story, logged on directly", () => {
  it("is a WI pai with the default settings and a task with Bug in Também apontar direto em", () => {
    expect(isTask(ctxWith(DEFAULT_SETTINGS), items.get(200)!)).toBe(false);
    expect(isTask(ctxWith(BUG_AS_TASK), items.get(200)!)).toBe(true);
  });

  it("starts the timer on the Bug itself: no task created, Bug and User Story Active", async () => {
    const timer = await startTimer(ctxWith(BUG_AS_TASK), items.get(200)!);
    expect(timer?.workItem).toMatchObject({ id: 200, type: "Bug", parentId: 100 });
    expect(items.get(200)!.state).toBe("Active");
    expect(items.get(100)!.state).toBe("Active");
    expect([...items.values()].filter((t) => t.parentId === 200)).toEqual([]);
  });

  it("pauses: hours on the Bug, which stays Active (the Bug has no Stopped)", async () => {
    const ctx = ctxWith(BUG_AS_TASK);
    await startTimer(ctx, items.get(200)!);
    timerDoc = { ...timerDoc!, segments: [{ start: new Date(Date.now() - 30 * 60_000).toISOString() }] };
    const entry = await pauseTimer(ctx, timerDoc);
    expect(entry).toMatchObject({ workItemId: 200, workItemType: "Bug", parentId: 100, minutes: 30 });
    expect(items.get(200)).toMatchObject({ state: "Active", completed: 0.5, remaining: 2.5 });
    expect(live("tw-p1-200")).toHaveLength(1);
    expect(writes.every((w) => w.changes.state !== "Stopped")).toBe(true);
  });

  it("concludes the Bug as Resolved, and the Task still as Closed", async () => {
    const ctx = ctxWith(BUG_AS_TASK);
    await createEntry(ctx, { task: items.get(200)!, draft: draft(60), close: true, remaining: 0 }, "manual");
    expect(items.get(200)).toMatchObject({ state: "Resolved", completed: 1, remaining: 0 });
    await createEntry(ctx, { task: items.get(11)!, draft: draft(60), close: true, remaining: 0 }, "manual");
    expect(items.get(11)!.state).toBe("Closed");
  });

  it("reopens a resolved Bug when work starts on it again", async () => {
    items.set(200, { ...items.get(200)!, state: "Resolved", remaining: 0, original: 3 });
    await startTimer(ctxWith(BUG_AS_TASK), items.get(200)!);
    expect(items.get(200)!.state).toBe("Active");
  });

  it("is offered among the User Story's tasks when starting on the story", async () => {
    await startOnParent(ctxWith(BUG_AS_TASK), items.get(100)!, "timer");
    expect(dialogs[0]).toMatchObject({ kind: "start" });
    expect(dialogs[0].children!.map((c) => c.id)).toEqual([11, 200]);
    // Without the setting, the story offers only its tasks.
    await startOnParent(ctxWith(DEFAULT_SETTINGS), items.get(100)!, "timer");
    expect(dialogs[1].children!.map((c) => c.id)).toEqual([11]);
  });
});
