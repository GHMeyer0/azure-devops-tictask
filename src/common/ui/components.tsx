import {
  Badge,
  Button,
  Caption1,
  Link,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  ProgressBar,
  SplitButton,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
  Tooltip,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { CheckmarkRegular, DeleteRegular, EditRegular, PauseRegular, PlayRegular } from "@fluentui/react-icons";
import { WorkItemTrackingServiceIds, type IWorkItemFormNavigationService } from "azure-devops-extension-api/WorkItemTracking";
import { Fragment, useEffect, useState } from "react";
import type { Breakdown } from "../domain/aggregate";
import { completedMismatch, consumption } from "../domain/remaining";
import { formatClock, formatDateBr, formatHours, formatMinutes, toLocalDate, toLocalTime } from "../domain/time";
import { isForgotten } from "../domain/timer";
import type { ActiveTimer, Settings, TaskInfo, TimeEntry, WorkItemSnapshot } from "../domain/types";
import { SDK } from "../sdk";
import { F, typeHasField } from "../wit/witService";
import { PageCard } from "./page";

const useStyles = makeStyles({
  stats: { display: "flex", gap: "8px", flexWrap: "wrap" },
  stat: {
    minWidth: "92px",
    padding: "8px 12px",
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground3,
    display: "flex",
    flexDirection: "column",
  },
  statValue: { fontSize: tokens.fontSizeBase500, fontWeight: tokens.fontWeightSemibold, lineHeight: tokens.lineHeightBase500 },
  timer: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" },
  clock: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase500, fontWeight: tokens.fontWeightSemibold },
  clockPaused: { color: tokens.colorNeutralForeground3 },
  warning: { color: tokens.colorPaletteDarkOrangeForeground1 },
  bars: { display: "flex", flexDirection: "column", gap: "6px" },
  barRow: { display: "grid", gridTemplateColumns: "minmax(110px, 180px) 1fr 56px", alignItems: "center", gap: "8px" },
  bar: { height: "10px", borderRadius: "3px", backgroundColor: tokens.colorBrandBackground },
  right: { textAlign: "right" },
  muted: { color: tokens.colorNeutralForeground3 },
  segments: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
  deleted: { textDecorationLine: "line-through", color: tokens.colorNeutralForeground4 },
  // Link without href renders a <button>: truncate it here, an ellipsis on the parent can't reach it.
  link: { display: "inline-block", maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "inherit", verticalAlign: "bottom" },
});

export async function openWorkItem(id: number): Promise<void> {
  const nav = await SDK.getService<IWorkItemFormNavigationService>(WorkItemTrackingServiceIds.WorkItemFormNavigationService);
  await nav.openWorkItem(id);
}

export function WorkItemLink({ id, title }: { id: number; title?: string }) {
  const st = useStyles();
  return (
    <Link className={st.link} onClick={() => openWorkItem(id)} title={title}>
      #{id}
      {title ? ` ${title}` : ""}
    </Link>
  );
}

export function ErrorBar({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <MessageBar intent="error">
      <MessageBarBody>{error}</MessageBarBody>
    </MessageBar>
  );
}

/**
 * Tasks whose Completed is not the sum of their entries (typed in the form, or saved before the
 * entry), with a button that sets it from the entries.
 */
export function CompletedMismatchBar({ tasks, entries, busy, onAdjust }: {
  tasks: (Pick<TaskInfo, "id" | "completed"> & Partial<Pick<TaskInfo, "type" | "project">>)[];
  entries: TimeEntry[];
  busy?: boolean;
  onAdjust: (taskIds: number[]) => void;
}) {
  // Types without Completed Work (e.g. Bug and Task in Scrum) keep the hours only in the entries.
  const [noCompleted, setNoCompleted] = useState<Set<number>>(new Set());
  const typesKey = tasks.map((t) => `${t.id}:${t.project ?? ""}:${t.type ?? ""}`).join("|");
  useEffect(() => {
    let alive = true;
    void Promise.all(tasks.map(async (t) => (t.type && !(await typeHasField({ type: t.type, project: t.project }, F.completed)) ? t.id : null))).then(
      (ids) => alive && setNoCompleted(new Set(ids.filter((id): id is number => id !== null))),
    );
    return () => {
      alive = false;
    };
  }, [typesKey]);
  const wrong = tasks
    .filter((t) => !noCompleted.has(t.id))
    .map((t) => ({ id: t.id, completed: t.completed, sum: completedMismatch(t.completed, entries.filter((e) => e.workItemId === t.id)) }))
    .filter((t): t is { id: number; completed: number | null; sum: number } => t.sum !== null);
  if (!wrong.length) return null;
  const text =
    wrong.length === 1 && tasks.length === 1
      ? `O Completed (${formatHours(wrong[0].completed ?? 0)}) é diferente da soma dos apontamentos (${formatHours(wrong[0].sum)}).`
      : `Completed diferente da soma dos apontamentos: ${wrong.map((t) => `#${t.id} ${formatHours(t.completed ?? 0)} × ${formatHours(t.sum)}`).join(", ")}.`;
  return (
    <MessageBar intent="warning" layout="multiline">
      <MessageBarBody>{text}</MessageBarBody>
      <MessageBarActions>
        <Button size="small" disabled={busy} onClick={() => onAdjust(wrong.map((t) => t.id))}>
          Ajustar
        </Button>
      </MessageBarActions>
    </MessageBar>
  );
}

export function StateBadge({ state, settings }: { state: string; settings: Settings }) {
  const s = settings.states;
  const color = s.closedStates.includes(state) ? "success" : state === s.active ? "brand" : s.pauseStates.includes(state) ? "warning" : "informative";
  return (
    <Badge appearance="tint" color={color} size="small">
      {state}
    </Badge>
  );
}

/** Estimado / Completo / Restante cards with the consumption bar. */
export function HoursSummary({ fields, extra }: { fields: Pick<WorkItemSnapshot, "original" | "remaining" | "completed">; extra?: React.ReactNode }) {
  const st = useStyles();
  const pct = consumption(fields);
  const over = pct !== null && pct > 100;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div className={st.stats}>
        <Stat label="Estimado" value={formatHours(fields.original)} />
        <Stat label="Completo" value={formatHours(fields.completed ?? 0)} />
        <Stat label="Restante" value={formatHours(fields.remaining)} />
        {pct !== null && <Stat label="Consumido" value={`${pct}%`} />}
        {extra}
      </div>
      {pct !== null && <ProgressBar value={Math.min(1, pct / 100)} color={over ? "error" : pct >= 90 ? "warning" : "brand"} thickness="large" />}
    </div>
  );
}

export function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  const st = useStyles();
  return (
    <div className={st.stat}>
      <Caption1>{label}</Caption1>
      <span className={st.statValue}>{value}</span>
    </div>
  );
}

export interface TimerHandlers {
  onPause: () => void;
  onPauseWithReason: () => void;
  onResume: () => void;
  onConclude: () => void;
}

/**
 * Clock + Pausar / Concluir for the user's timer. Pausar logs the time and leaves the task paused;
 * its ▾ part asks for a reason. It opens a dialog instead of a menu: a menu would be cut off by the
 * small form-group iframe. Retomar only shows for timers paused by versions before 0.7.0.
 */
export function TimerControls({ timer, elapsedMs, busy, onPause, onPauseWithReason, onResume, onConclude, showTarget, settings }: TimerHandlers & {
  timer: ActiveTimer;
  elapsedMs: number;
  busy: boolean;
  showTarget?: boolean;
  /** Flags a forgotten timer. */
  settings?: Settings;
}) {
  const st = useStyles();
  const running = timer.status === "running";
  const since = timer.segments.at(-1)?.start;
  const forgotten = !!settings && !!since && isForgotten(timer, settings);
  return (
    <div className={st.timer}>
      <span className={`${st.clock} ${running ? "" : st.clockPaused}`}>{formatClock(elapsedMs)}</span>
      {!running && (
        <Button size="small" icon={<PlayRegular />} onClick={onResume} disabled={busy}>
          Retomar
        </Button>
      )}
      <SplitButton
        size="small"
        icon={<PauseRegular />}
        disabled={busy}
        primaryActionButton={{ onClick: onPause, title: "Larguei esta task por agora: aponta o tempo e a task fica parada" }}
        menuButton={{ onClick: onPauseWithReason, title: "Pausar com motivo…", "aria-label": "Pausar com motivo" }}
      >
        Pausar
      </SplitButton>
      <Button size="small" icon={<CheckmarkRegular />} onClick={onConclude} disabled={busy} title="Terminei esta task: aponta o tempo e conclui">
        Concluir
      </Button>
      {showTarget && (
        <Text size={200}>
          {running ? "Em andamento" : "Pausado na versão anterior"}: <WorkItemLink id={timer.workItem.id} title={timer.workItem.title} /> · {timer.activity}
        </Text>
      )}
      {forgotten && since && (
        <Caption1 className={st.warning}>
          Rodando desde {toLocalDate(since) === toLocalDate(new Date()) ? "" : `${formatDateBr(toLocalDate(since))} `}
          {toLocalTime(since)}: ao pausar, confirme até que horas trabalhou.
        </Caption1>
      )}
    </div>
  );
}

export function BreakdownBars({ items, colorOf }: { items: Breakdown[]; colorOf?: (label: string) => string | undefined }) {
  const st = useStyles();
  const max = Math.max(1, ...items.map((i) => i.minutes));
  if (!items.length) return <Caption1 className={st.muted}>Sem apontamentos.</Caption1>;
  return (
    <div className={st.bars}>
      {items.map((i) => (
        <div key={i.label} className={st.barRow}>
          <Text size={200} truncate wrap={false} title={i.label}>
            {i.label}
          </Text>
          <div className={st.bar} style={{ width: `${(i.minutes / max) * 100}%`, backgroundColor: colorOf?.(i.label) }} />
          <Text size={200} weight="semibold" className={st.right}>
            {formatMinutes(i.minutes)}
          </Text>
        </div>
      ))}
    </div>
  );
}

/** Entries list with start/end, pauses, who and actions (like the TimeLog "Time Log" tab). */
export function EntriesTable({ entries, showTask, projectOf, canEdit, onEdit, onDelete }: {
  entries: TimeEntry[];
  showTask?: boolean;
  /** Shows a Projeto column (entries of several projects). */
  projectOf?: (e: TimeEntry) => string;
  canEdit: (e: TimeEntry) => boolean;
  onEdit: (e: TimeEntry) => void;
  onDelete: (e: TimeEntry) => void;
}) {
  const st = useStyles();
  const [open, setOpen] = useState<string | null>(null);
  if (!entries.length) return <Caption1 className={st.muted}>Nenhum apontamento ainda.</Caption1>;
  return (
    <Table size="small" aria-label="Apontamentos">
      <TableHeader>
        <TableRow>
          <TableHeaderCell style={{ width: 90 }}>Data</TableHeaderCell>
          <TableHeaderCell style={{ width: 110 }}>Horário</TableHeaderCell>
          <TableHeaderCell style={{ width: 70 }}>Horas</TableHeaderCell>
          <TableHeaderCell>Usuário</TableHeaderCell>
          {projectOf && <TableHeaderCell>Projeto</TableHeaderCell>}
          {showTask && <TableHeaderCell>Task</TableHeaderCell>}
          <TableHeaderCell>Atividade</TableHeaderCell>
          <TableHeaderCell>Comentário</TableHeaderCell>
          <TableHeaderCell style={{ width: 76 }} />
        </TableRow>
      </TableHeader>
      <TableBody>
        {entries.map((e) => {
          const pauses = e.segments.length - 1;
          const editable = canEdit(e);
          return (
            <Fragment key={e.id}>
              <TableRow>
                <TableCell>{formatDateBr(e.date)}</TableCell>
                <TableCell>
                  {toLocalTime(e.start)}–{toLocalTime(e.end)}
                  {pauses > 0 && (
                    <Link className={st.segments} onClick={() => setOpen(open === e.id ? null : e.id)}>
                      {" "}
                      ({pauses} {pauses === 1 ? "pausa" : "pausas"})
                    </Link>
                  )}
                </TableCell>
                <TableCell>
                  <Text weight="semibold">{formatMinutes(e.minutes)}</Text>
                </TableCell>
                <TableCell>{e.userName}</TableCell>
                {projectOf && <TableCell>{projectOf(e)}</TableCell>}
                {showTask && (
                  <TableCell>
                    <WorkItemLink id={e.workItemId} title={e.workItemTitle} />
                  </TableCell>
                )}
                <TableCell>{e.activity}</TableCell>
                <TableCell>
                  <Text size={200} title={historyText(e)}>
                    {entryNote(e)}
                  </Text>
                </TableCell>
                <TableCell>
                  {editable && (
                    <>
                      <Tooltip content="Editar" relationship="label">
                        <Button size="small" appearance="subtle" icon={<EditRegular />} onClick={() => onEdit(e)} />
                      </Tooltip>
                      <Tooltip content="Excluir" relationship="label">
                        <Button size="small" appearance="subtle" icon={<DeleteRegular />} onClick={() => onDelete(e)} />
                      </Tooltip>
                    </>
                  )}
                </TableCell>
              </TableRow>
              {open === e.id && (
                <TableRow>
                  <TableCell colSpan={showTask ? 8 : 7} className={st.segments}>
                    Trechos trabalhados: {e.segments.map((s) => `${toLocalTime(s.start)}–${toLocalTime(s.end)}`).join(" · ")}
                  </TableCell>
                </TableRow>
              )}
            </Fragment>
          );
        })}
      </TableBody>
    </Table>
  );
}

/** Comment plus the pause reason or next step of the entry ("Aguardando revisão. PR !1234"). */
export function entryNote(e: TimeEntry): string {
  const reason = [e.reason, e.reasonDetail].filter(Boolean).join(". ");
  return [e.comment, reason && `Motivo: ${reason}`].filter(Boolean).join(" · ");
}

function historyText(e: TimeEntry): string {
  return e.history.map((h) => `${new Date(h.at).toLocaleString("pt-BR")} · ${h.by} · ${h.action} ${h.detail}`).join("\n");
}

/** Work item type of a parent (Bug / User Story / Technical Story…) as a small colored badge. */
export function TypeBadge({ type }: { type: string }) {
  if (!type) return null;
  const t = type.toLowerCase();
  const color = t.includes("bug") ? "danger" : t.includes("technical") ? "informative" : t.includes("story") || t.includes("backlog") ? "brand" : "subtle";
  return (
    <Badge appearance="tint" color={color} size="small" style={{ flexShrink: 0 }}>
      {type}
    </Badge>
  );
}

/** Titled block, rendered as a Fluent card like the rest of the pages (see ui/page.tsx). */
export function Section({ title, description, actions, children }: { title: string; description?: string; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div style={{ marginTop: 12 }}>
      <PageCard title={title} description={description} action={actions ? <div style={{ display: "flex", gap: 4 }}>{actions}</div> : undefined}>
        {children}
      </PageCard>
    </div>
  );
}
