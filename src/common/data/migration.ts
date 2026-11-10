import { completedMismatch } from "../domain/remaining";
import { errorMessage } from "../errors";
import { emit } from "../events";
import { extensionFullId } from "../sdk";
import { buildExport, prepareForImport, type ExportFile } from "../domain/exportFile";
import { mergeSettings, taskTypesOf } from "../domain/settings";
import { addDays, monthKeys, toLocalDate } from "../domain/time";
import { syncCompleted, type Ctx } from "../actions";
import { timeLogToEntries, type TimeLogRow } from "../domain/timelogImport";
import type { Settings, TimeEntry } from "../domain/types";
import { F, getExistingWorkItems, titlesOf, typeHasField } from "../wit/witService";
import { listMonth, saveEntry } from "./entriesRepo";
import { loadPeople } from "./people";
import { saveSettings } from "./settingsRepo";

/**
 * Months are stored as separate collections and there is no list of them, so the export scans
 * every month from this one until a year ahead (entries can be dated in the future). 2020: entries
 * imported from Time Log go back to 2021.
 */
export const EXPORT_FIRST_MONTH = "2020-01-01";

export type Progress = (done: number, total: number) => void;

async function pool<T>(items: T[], size: number, fn: (item: T) => Promise<void>, progress?: Progress): Promise<void> {
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++];
      await fn(item);
      progress?.(++done, items.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
}

export async function exportProject(ctx: Ctx, progress?: Progress): Promise<ExportFile> {
  const months = monthKeys(EXPORT_FIRST_MONTH, addDays(toLocalDate(new Date()), 366));
  const entries: TimeEntry[] = [];
  await pool(months, 6, async (key) => void entries.push(...(await listMonth(ctx.projectId, key))), progress);
  return buildExport(entries, ctx.settings, { by: ctx.user, extension: extensionFullId(), projectId: ctx.projectId, projectName: ctx.projectName, at: new Date().toISOString() });
}

/**
 * Writes the exported entries into this extension's storage (same ids → re-running is safe).
 * Work item fields are not touched: Completed/Remaining were already applied when the hours
 * were logged in the source extension.
 */
export async function importProject(ctx: Ctx, file: ExportFile, options: { settings: boolean }, progress?: Progress): Promise<{ entries: number; settings?: Settings }> {
  const entries = prepareForImport(file.entries, { projectId: ctx.projectId, by: ctx.user.displayName, at: new Date().toISOString(), sourceExtension: file.source.extension });
  await pool(entries, 5, async (e) => void (await saveEntry(e)), progress);
  let settings: Settings | undefined;
  if (options.settings && file.settings) {
    settings = mergeSettings(file.settings);
    await saveSettings(ctx.projectId, settings);
  }
  emit({ type: "entries", workItemIds: [...new Set(entries.map((e) => e.workItemId))] });
  return { entries: entries.length, settings };
}

/**
 * Writes the rows of a Time Log CSV as entries of this project. Work item fields are not touched:
 * Time Log already applied the hours to Completed/Remaining. Work items that no longer exist keep
 * only their id.
 */
export async function importTimeLog(ctx: Ctx, rows: TimeLogRow[], progress?: Progress): Promise<{ entries: number; missingWorkItems: number[] }> {
  const items = await getExistingWorkItems(rows.map((r) => r.workItemId));
  const parentTitles = await titlesOf(items.map((i) => i.parentId).filter((id): id is number => !!id)).catch(() => new Map<number, string>());
  const workItems = new Map(items.map((i) => [i.id, { title: i.title, type: i.type, parentId: i.parentId, parentTitle: i.parentId ? parentTitles.get(i.parentId) : undefined }]));
  const people = await loadPeople(ctx.projectId).catch(() => []);
  const entries = timeLogToEntries(rows, {
    projectId: ctx.projectId,
    by: { id: ctx.user.id, displayName: ctx.user.displayName },
    at: new Date().toISOString(),
    activities: ctx.settings.activities.map((a) => a.name),
    workItems,
    emails: new Map(people.map((p) => [p.id, p.email])),
  });
  await pool(entries, 5, async (e) => void (await saveEntry(e)), progress);
  emit({ type: "entries", workItemIds: [...new Set(entries.map((e) => e.workItemId))] });
  return { entries: entries.length, missingWorkItems: [...new Set(rows.map((r) => r.workItemId))].filter((id) => !workItems.has(id)) };
}

/** A task whose Completed is not the sum of its entries. */
export interface CompletedMismatch {
  id: number;
  title: string;
  state: string;
  assignedTo?: string;
  completed: number | null;
  /** Sum of the entries, in hours. */
  fromEntries: number;
}

/**
 * Every task of the project with entries whose Completed differs from their sum (typed in the
 * form, or saved by a version that wrote the task before the entry). Reads all months, like the
 * export. Only the task type counts: entries imported from Time Log may sit on Epics or Issues,
 * which have no Completed.
 */
export async function findCompletedMismatches(ctx: Ctx, progress?: Progress): Promise<{ tasks: number; mismatches: CompletedMismatch[] }> {
  const months = monthKeys(EXPORT_FIRST_MONTH, addDays(toLocalDate(new Date()), 366));
  const byTask = new Map<number, TimeEntry[]>();
  await pool(
    months,
    6,
    async (key) => {
      for (const e of await listMonth(ctx.projectId, key)) byTask.set(e.workItemId, [...(byTask.get(e.workItemId) ?? []), e]);
    },
    progress,
  );
  const candidates = (await getExistingWorkItems([...byTask.keys()])).filter((t) => taskTypesOf(ctx.settings).includes(t.type));
  // A type without Completed Work (Scrum) keeps the hours only in the entries: nothing to compare.
  const withField = await Promise.all(candidates.map((t) => typeHasField({ type: t.type, project: t.project ?? ctx.projectName }, F.completed)));
  const tasks = candidates.filter((_, i) => withField[i]);
  const mismatches = tasks
    .map((t) => ({ t, sum: completedMismatch(t.completed, byTask.get(t.id) ?? []) }))
    .filter((x): x is { t: (typeof tasks)[number]; sum: number } => x.sum !== null)
    .map(({ t, sum }) => ({ id: t.id, title: t.title, state: t.state, assignedTo: t.assignedTo?.displayName, completed: t.completed, fromEntries: sum }))
    .sort((a, b) => a.id - b.id);
  return { tasks: tasks.length, mismatches };
}

/** Sets Completed = sum of the entries on each task; returns the ids that could not be saved. */
export async function adjustCompleted(ctx: Ctx, ids: number[], progress?: Progress): Promise<{ id: number; error: string }[]> {
  const failed: { id: number; error: string }[] = [];
  await pool(
    ids,
    3,
    async (id) => {
      await syncCompleted(ctx, id).catch((e) => void failed.push({ id, error: errorMessage(e) }));
    },
    progress,
  );
  return failed.sort((a, b) => a.id - b.id);
}
