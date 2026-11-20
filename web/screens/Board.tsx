import {
  closestCorners,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { nextStatuses } from "../../src/domain/rules";
import { useBoard, useMoveTask, type TaskStatus, type TaskWithProject } from "../api";
import { movesNext } from "../components/TaskCard";
import { ProjectPicker } from "../components/ProjectPicker";
import { useOpenTask, useOpenTaskId } from "../components/TaskDrawer";
import { Badge, Button, Loading } from "../components/ui";
import { shortDate, todayString } from "../labels";

const COLUMNS = [
  { status: "inbox", label: "Inbox" },
  { status: "later", label: "後で" },
  { status: "next", label: "次" },
  { status: "standby", label: "エージェント待ち" },
  { status: "doing", label: "作業中" },
  { status: "in_review", label: "レビュー待ち" },
  { status: "done", label: "完了(7日)" },
] as const satisfies readonly { status: TaskStatus; label: string }[];

type ColumnStatus = (typeof COLUMNS)[number]["status"];
type Columns = Record<ColumnStatus, string[]>;

const isColumn = (id: UniqueIdentifier): id is ColumnStatus => COLUMNS.some((c) => c.status === id);

// ドラッグで移せる列か。差し戻し(コメント必須)はレビュー画面で行う
function canDrop(task: TaskWithProject, to: TaskStatus): boolean {
  if (to === task.status) return true;
  if (!nextStatuses(task.status, "user").includes(to)) return false;
  if (task.status === "in_review" && to === "standby") return false;
  return true;
}

function groupByColumn(tasks: TaskWithProject[]): Columns {
  const columns = Object.fromEntries(COLUMNS.map((c) => [c.status, [] as string[]])) as Columns;
  for (const t of tasks) {
    if (isColumn(t.status)) columns[t.status].push(t.id);
  }
  return columns;
}

// プロジェクト横断のカンバン。列は状態、カードの縦の並びが優先順位
export function Board() {
  const { data: tasks = [], isLoading } = useBoard();
  const move = useMoveTask();
  const byId = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);
  const saved = useMemo(() => groupByColumn(tasks), [tasks]);
  // ドラッグ中だけ使う並び。サーバーのデータ(楽観的更新を含む)が変わったら破棄する
  const [draft, setDraft] = useState<Columns | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  // プロジェクト未定の inbox のカードを他の列へ移すとき、プロジェクトを選ぶまで保留する
  const [pending, setPending] = useState<PendingMove | null>(null);
  const drawerOpen = useOpenTaskId() !== null;
  const scroller = useRef<HTMLDivElement>(null);
  // 読み込み中は列がまだないので、表示されてから付ける
  const panning = useDragToScroll(scroller, !isLoading);
  // ドラッグ中の再取得(フォーカス時など)では並びを捨てない
  const dragging = useRef(false);
  useEffect(() => {
    if (!dragging.current) setDraft(null);
  }, [tasks]);

  const sensors = useSensors(
    // クリックで詳細を開けるよう、少し動かしてからドラッグを始める
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    // タッチは長押しで掴む。普通のスワイプは横スクロールに使う
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
    // Enter は詳細を開くのに使うので、キーボードでの移動は Space で始める
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space"] },
    }),
  );

  if (isLoading) return <Loading />;

  const columns = draft ?? saved;
  const active = activeId ? byId.get(activeId) : undefined;
  const findColumn = (id: UniqueIdentifier): ColumnStatus | undefined =>
    isColumn(id) ? id : COLUMNS.find((c) => columns[c.status].includes(String(id)))?.status;

  const onDragStart = ({ active }: DragStartEvent) => {
    dragging.current = true;
    setActiveId(String(active.id));
    setDraft(saved);
  };

  // 別の列の上に来たら、その場でカードを移して見せる(移せない列は無視)
  const onDragOver = ({ active, over }: DragOverEvent) => {
    if (!over || !draft) return;
    const task = byId.get(String(active.id));
    const from = findColumn(active.id);
    const to = findColumn(over.id);
    if (!task || !from || !to || from === to || !canDrop(task, to)) return;
    setDraft((current) => {
      if (!current) return current;
      const target = current[to];
      const overIndex = isColumn(over.id) ? target.length : target.indexOf(String(over.id));
      const index = overIndex < 0 ? target.length : overIndex;
      return {
        ...current,
        [from]: current[from].filter((id) => id !== active.id),
        [to]: [...target.slice(0, index), String(active.id), ...target.slice(index)],
      };
    });
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    dragging.current = false;
    setActiveId(null);
    const task = byId.get(String(active.id));
    const column = findColumn(active.id);
    if (!draft || !over || !task || !column || findColumn(over.id) !== column) {
      setDraft(null);
      return;
    }
    let list = draft[column];
    const from = list.indexOf(task.id);
    const to = isColumn(over.id) ? from : list.indexOf(String(over.id));
    if (from !== to) list = arrayMove(list, from, to);

    const index = list.indexOf(task.id);
    const prevId = list[index - 1] ?? null;
    const nextId = list[index + 1] ?? null;
    const before = saved[task.status as ColumnStatus] ?? [];
    const savedIndex = before.indexOf(task.id);
    const unchanged =
      column === task.status &&
      (before[savedIndex - 1] ?? null) === prevId &&
      (before[savedIndex + 1] ?? null) === nextId;
    if (unchanged) {
      setDraft(null);
      return;
    }
    // 楽観的更新でボードのデータが変わると draft は破棄される
    setDraft({ ...draft, [column]: list });
    const input = { id: task.id, to: column === task.status ? undefined : column, prevId, nextId };
    if (task.status === "inbox" && column !== "inbox" && !task.projectId) {
      setPending({ ...input, title: task.title });
      return;
    }
    move.mutate(input, { onError: () => setDraft(null) });
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDragCancel={() => {
        dragging.current = false;
        setActiveId(null);
        setDraft(null);
      }}
    >
      <div
        ref={scroller}
        className={`-mx-4 flex gap-3 overflow-x-auto px-4 pb-4 ${panning ? "cursor-grabbing select-none" : "snap-x"}`}
      >
        {COLUMNS.map(({ status, label }) => (
          <Column
            key={status}
            status={status}
            label={label}
            taskIds={columns[status]}
            byId={byId}
            dimmed={!!active && !canDrop(active, status)}
          />
        ))}
        {/* 詳細パネル(幅 32rem)に隠れる右端の列までスクロールできるようにする */}
        {drawerOpen && <div aria-hidden className="hidden w-[32rem] shrink-0 sm:block" />}
      </div>
      <DragOverlay>{active && <CardBody task={active} lifted />}</DragOverlay>
      {pending && (
        <ChooseProject
          pending={pending}
          onCancel={() => {
            setPending(null);
            setDraft(null);
          }}
          onChoose={(projectId) => {
            const { title: _, ...input } = pending;
            setPending(null);
            move.mutate({ ...input, projectId }, { onError: () => setDraft(null) });
          }}
        />
      )}
    </DndContext>
  );
}

// マウスで列の背景(カード以外)をつかんで左右にドラッグすると、ボードを横にスクロールする。
// カードの上で始めたドラッグはカードの移動に使うので対象外。タッチは標準のスワイプでスクロールできるので対象外
function useDragToScroll(ref: RefObject<HTMLDivElement | null>, enabled: boolean): boolean {
  const [panning, setPanning] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el) return;
    let start: { x: number; scrollLeft: number; pointerId: number } | null = null;

    const onDown = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      const target = e.target as Element;
      if (target.closest("[data-board-card], button, a, input, select, textarea, [role='dialog']")) return;
      // 横にはみ出していなければスクロールしない
      if (el.scrollWidth <= el.clientWidth) return;
      e.preventDefault(); // 文字の選択を始めない
      start = { x: e.clientX, scrollLeft: el.scrollLeft, pointerId: e.pointerId };
      el.setPointerCapture(e.pointerId);
      setPanning(true);
    };
    const onMove = (e: PointerEvent) => {
      if (!start || e.pointerId !== start.pointerId) return;
      el.scrollLeft = start.scrollLeft - (e.clientX - start.x);
    };
    const onUp = (e: PointerEvent) => {
      if (!start || e.pointerId !== start.pointerId) return;
      start = null;
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
      setPanning(false);
    };

    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
    return () => {
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
    };
  }, [ref, enabled]);
  return panning;
}

type PendingMove = {
  id: string;
  to?: TaskStatus;
  prevId: string | null;
  nextId: string | null;
  title: string;
};

// inbox のカードをプロジェクト未定のまま他の列へ移したときに、プロジェクトを選ぶ
function ChooseProject({
  pending,
  onCancel,
  onChoose,
}: {
  pending: PendingMove;
  onCancel: () => void;
  onChoose: (projectId: string) => void;
}) {
  const [projectId, setProjectId] = useState<string | null>(null);
  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-ink/30 p-4" onClick={onCancel}>
      <div
        role="dialog"
        aria-label="プロジェクトを選ぶ"
        className="w-full max-w-sm space-y-3 rounded-xl bg-bg p-4 shadow-lg"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === "Escape" && onCancel()}
      >
        <p className="text-sm">
          「{pending.title}」をどのプロジェクトに入れますか?
        </p>
        <ProjectPicker value={projectId} onChange={setProjectId} allowEmpty={false} />
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={onCancel}>
            やめる
          </Button>
          <Button size="sm" variant="primary" disabled={!projectId} onClick={() => projectId && onChoose(projectId)}>
            移す
          </Button>
        </div>
      </div>
    </div>
  );
}

function Column({
  status,
  label,
  taskIds,
  byId,
  dimmed,
}: {
  status: ColumnStatus;
  label: string;
  taskIds: string[];
  byId: Map<string, TaskWithProject>;
  dimmed: boolean;
}) {
  // カードがない列にも落とせるよう、列自体も落とし先にする
  const { setNodeRef } = useDroppable({ id: status, disabled: dimmed });
  return (
    <section
      ref={setNodeRef}
      className={`flex w-72 shrink-0 snap-start flex-col rounded-xl bg-sunken p-2 transition-opacity ${dimmed ? "opacity-40" : ""}`}
    >
      <h2 className="flex items-baseline justify-between px-1.5 pt-0.5 pb-2 text-sm font-medium">
        {label}
        <span className="text-xs text-muted">{taskIds.length}</span>
      </h2>
      <SortableContext id={status} items={taskIds} strategy={verticalListSortingStrategy}>
        <div className="flex min-h-12 flex-1 flex-col gap-1.5">
          {taskIds.map((id) => {
            const task = byId.get(id);
            return task ? <SortableCard key={id} task={task} /> : null;
          })}
        </div>
      </SortableContext>
    </section>
  );
}

function SortableCard({ task }: { task: TaskWithProject }) {
  const openTask = useOpenTask();
  const selected = useOpenTaskId() === task.id;
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: task.id });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      {...attributes}
      {...listeners}
      data-board-card
      onClick={() => openTask(task.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          openTask(task.id);
          return;
        }
        listeners?.onKeyDown?.(e);
      }}
      className={`rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-user ${selected ? "ring-2 ring-user" : ""} ${isDragging ? "opacity-30" : ""}`}
    >
      <CardBody task={task} />
    </div>
  );
}

function CardBody({ task, lifted = false }: { task: TaskWithProject; lifted?: boolean }) {
  const today = todayString();
  const side = movesNext(task);
  const open = task.status !== "done";
  return (
    <div
      className={`cursor-grab rounded-lg border border-line border-l-[3px] bg-surface px-3 py-2 text-left select-none hover:border-muted ${side === "agent" ? "border-l-agent" : "border-l-user"} ${lifted ? "cursor-grabbing shadow-lg" : "shadow-[0_1px_0_rgba(0,0,0,0.04)]"} ${!open && !lifted ? "opacity-60" : ""}`}
    >
      <div className="text-sm leading-snug">{task.title}</div>
      <div className="mt-1.5 flex flex-wrap items-center gap-1 text-xs text-muted">
        {task.projectName && <span className="truncate rounded bg-sunken px-1.5 py-0.5">{task.projectName}</span>}
        {task.assigneeType === "agent" && task.status !== "in_review" && open && <Badge tone="agent">エージェント</Badge>}
        {task.scheduledOn && open && (
          <Badge tone={task.scheduledOn < today ? "warn" : "neutral"}>予定 {shortDate(task.scheduledOn)}</Badge>
        )}
        {task.dueOn && open && <Badge tone={task.dueOn <= today ? "warn" : "neutral"}>締切 {shortDate(task.dueOn)}</Badge>}
      </div>
    </div>
  );
}
