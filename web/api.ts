import { MutationCache, QueryClient, useMutation, useQuery } from "@tanstack/react-query";
import { hc, type ClientResponse } from "hono/client";
import type { SuccessStatusCode } from "hono/utils/http-status";
import type { Project, Task, TaskStatus } from "../src/db/schema";
import type { AppType } from "../src/index";

export type { Project, Task, TaskStatus };
export type TaskWithProject = Task & { projectName: string | null };

const client = hc<AppType>("/");
const api = client.api;

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

// 2xx のレスポンスの本文の型だけを取り出す(検証エラーの 400 などを除く)
type OkBody<R> =
  R extends ClientResponse<infer T, infer S, infer _F> ? (S extends SuccessStatusCode ? T : never) : never;

async function unwrap<R extends ClientResponse<any, any, any>>(req: Promise<R>): Promise<OkBody<R>> {
  const res = await req;
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new ApiError(body?.message ?? `${res.status} ${res.statusText}`, res.status);
  }
  return (await res.json()) as OkBody<R>;
}

// 更新の失敗は画面下のトーストで知らせる(App が受け取る)
export const ERROR_EVENT = "entwurf:error";

export const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 10_000, refetchOnWindowFocus: true } },
  mutationCache: new MutationCache({
    onError: (e) => window.dispatchEvent(new CustomEvent(ERROR_EVENT, { detail: e.message })),
  }),
});

// 個人用で件数も少ないので、更新のたびに全クエリを取り直す
const invalidateAll = () => queryClient.invalidateQueries();

// --- 取得 ---

const BOARD_KEY = ["views", "board"] as const;

export const useHumanView = () =>
  useQuery({ queryKey: ["views", "human"], queryFn: () => unwrap(api.views.human.$get()) });
export const useTodayView = () =>
  useQuery({ queryKey: ["views", "today"], queryFn: () => unwrap(api.views.today.$get()) });
export const useInbox = () =>
  useQuery({ queryKey: ["views", "inbox"], queryFn: () => unwrap(api.views.inbox.$get()) });
export const useInReview = () =>
  useQuery({
    queryKey: ["views", "in-review"],
    queryFn: () => unwrap(api.views["in-review"].$get()),
  });
export const useBoard = () =>
  useQuery({ queryKey: BOARD_KEY, queryFn: () => unwrap(api.views.board.$get()) });
export const useWarnings = () =>
  useQuery({ queryKey: ["warnings"], queryFn: () => unwrap(api.warnings.$get()) });
export const useProjects = () =>
  useQuery({ queryKey: ["projects"], queryFn: () => unwrap(api.projects.$get()) });
export const useProjectTasks = (id: string) =>
  useQuery({
    queryKey: ["projects", id, "tasks"],
    queryFn: () => unwrap(api.projects[":id"].tasks.$get({ param: { id } })),
  });
export const useAgents = () =>
  useQuery({ queryKey: ["agents"], queryFn: () => unwrap(api.agents.$get()) });
export const useTaskDetail = (id: string) =>
  useQuery({
    queryKey: ["tasks", id],
    queryFn: () => unwrap(api.tasks[":id"].$get({ param: { id } })),
    // URL で存在しない ID を開いたときは、取り直さずにすぐ「見つかりません」と出す
    retry: (count, e) => !(e instanceof ApiError && e.status === 404) && count < 3,
  });
// Context の持ち主。API のパスに合わせて複数形
export type ContextOwner = "tasks" | "projects";

// 持ち主自身の Context(value を含む)
export const useOwnContexts = (owner: ContextOwner, id: string | null) =>
  useQuery({
    queryKey: ["contexts", owner, id],
    queryFn: () => unwrap(api[":owner"][":id"].contexts.$get({ param: { owner, id: id! } })),
    enabled: id !== null,
  });

// --- 更新 ---

type CreateTaskInput = Parameters<typeof api.tasks.$post>[0]["json"];
type UpdateTaskInput = Parameters<(typeof api.tasks)[":id"]["$patch"]>[0]["json"];
type TransitionInput = Parameters<(typeof api.tasks)[":id"]["transition"]["$post"]>[0]["json"];
type CreateProjectInput = Parameters<typeof api.projects.$post>[0]["json"];
type UpdateProjectInput = Parameters<(typeof api.projects)[":id"]["$patch"]>[0]["json"];
type PutContextInput = Parameters<
  (typeof api)[":owner"][":id"]["contexts"][":key"]["$put"]
>[0]["json"];

export const useCreateTask = () =>
  useMutation({
    mutationFn: (json: CreateTaskInput) => unwrap(api.tasks.$post({ json })),
    onSuccess: invalidateAll,
  });

export const useUpdateTask = () =>
  useMutation({
    mutationFn: ({ id, ...json }: UpdateTaskInput & { id: string }) =>
      unwrap(api.tasks[":id"].$patch({ param: { id }, json })),
    onSuccess: invalidateAll,
  });

export const useTransition = () =>
  useMutation({
    mutationFn: ({ id, ...json }: TransitionInput & { id: string }) =>
      unwrap(api.tasks[":id"].transition.$post({ param: { id }, json })),
    onSuccess: invalidateAll,
  });

type MoveInput = {
  id: string;
  to?: TaskStatus;
  prevId: string | null;
  nextId: string | null;
  // inbox から出すときの所属プロジェクト
  projectId?: string;
};

// ボードでのカード移動。結果を待たずに画面上で動かし、終わったら取り直す
export const useMoveTask = () =>
  useMutation({
    mutationFn: ({ id, ...json }: MoveInput) => unwrap(api.tasks[":id"].move.$post({ param: { id }, json })),
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: BOARD_KEY });
      queryClient.setQueryData<TaskWithProject[]>(BOARD_KEY, (tasks) => tasks && placeTask(tasks, input));
    },
    onSettled: invalidateAll,
  });

// 一覧の中でタスクを prev の直後(なければ next の直前、どちらもなければ末尾)に置き直す
function placeTask(tasks: TaskWithProject[], input: MoveInput): TaskWithProject[] {
  const { id, to, prevId, nextId } = input;
  const moving = tasks.find((t) => t.id === id);
  if (!moving) return tasks;
  const rest = tasks.filter((t) => t.id !== id);
  const placed = { ...moving, status: to ?? moving.status, projectId: input.projectId ?? moving.projectId };
  const prevIndex = prevId ? rest.findIndex((t) => t.id === prevId) : -1;
  const nextIndex = nextId ? rest.findIndex((t) => t.id === nextId) : -1;
  const at = prevIndex >= 0 ? prevIndex + 1 : nextIndex >= 0 ? nextIndex : rest.length;
  return [...rest.slice(0, at), placed, ...rest.slice(at)];
}

type CommentRef = { id: string; commentId: string };

export const useUpdateComment = () =>
  useMutation({
    mutationFn: ({ id, commentId, body }: CommentRef & { body: string }) =>
      unwrap(api.tasks[":id"].comments[":commentId"].$patch({ param: { id, commentId }, json: { body } })),
    onSuccess: invalidateAll,
  });

export const useDeleteComment = () =>
  useMutation({
    mutationFn: async ({ id, commentId }: CommentRef) => {
      const res = await api.tasks[":id"].comments[":commentId"].$delete({ param: { id, commentId } });
      if (!res.ok) throw new ApiError(`${res.status} ${res.statusText}`);
    },
    onSuccess: invalidateAll,
  });

export const useAddComment = () =>
  useMutation({
    mutationFn: ({ id, body }: { id: string; body: string }) =>
      unwrap(api.tasks[":id"].comments.$post({ param: { id }, json: { body } })),
    onSuccess: invalidateAll,
  });

export const useCreateProject = () =>
  useMutation({
    mutationFn: (json: CreateProjectInput) => unwrap(api.projects.$post({ json })),
    onSuccess: invalidateAll,
  });

export const useUpdateProject = () =>
  useMutation({
    mutationFn: ({ id, ...json }: UpdateProjectInput & { id: string }) =>
      unwrap(api.projects[":id"].$patch({ param: { id }, json })),
    onSuccess: invalidateAll,
  });

type ContextRef = { owner: ContextOwner; id: string; key: string };

export const usePutContext = () =>
  useMutation({
    mutationFn: ({ owner, id, key, ...json }: PutContextInput & ContextRef) =>
      unwrap(api[":owner"][":id"].contexts[":key"].$put({ param: { owner, id, key }, json })),
    onSuccess: invalidateAll,
  });

export const useUploadContextFile = () =>
  useMutation({
    mutationFn: ({ owner, id, key, file, description }: ContextRef & { file: File; description: string }) =>
      unwrap(
        api[":owner"][":id"].contexts[":key"].file.$put({
          param: { owner, id, key },
          form: { file, description },
        }),
      ),
    onSuccess: invalidateAll,
  });

export const useDeleteContext = () =>
  useMutation({
    mutationFn: async ({ owner, id, key }: ContextRef) => {
      const res = await api[":owner"][":id"].contexts[":key"].$delete({ param: { owner, id, key } });
      if (!res.ok) throw new ApiError(`${res.status} ${res.statusText}`);
    },
    onSuccess: invalidateAll,
  });

// kind: file の本体の URL
export const contextFileUrl = ({ owner, id, key }: ContextRef, download = false) =>
  `/api/${owner}/${encodeURIComponent(id)}/contexts/${encodeURIComponent(key)}/file${download ? "?download=1" : ""}`;
