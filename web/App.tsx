import { useEffect, useRef, useState } from "react";
import { ERROR_EVENT, useInbox, useInReview } from "./api";
import { QuickAdd } from "./components/QuickAdd";
import { TaskDrawerProvider } from "./components/TaskDrawer";
import { href, taskIdOf, useRoute } from "./router";
import { Board } from "./screens/Board";
import { Home } from "./screens/Home";
import { Inbox } from "./screens/Inbox";
import { ProjectDetail } from "./screens/ProjectDetail";
import { Projects } from "./screens/Projects";
import { Review } from "./screens/Review";

export function App() {
  const hashRoute = useRoute();
  usePreventFileNavigation();
  // #/tasks/:id のときは詳細パネルを開き、背後には直前の画面を出す(直接開いたときは今日の画面)
  const openTaskId = taskIdOf(hashRoute);
  const lastScreen = useRef(openTaskId ? "/" : hashRoute);
  if (!openTaskId) lastScreen.current = hashRoute;
  const route = lastScreen.current;
  const projectMatch = route.match(/^\/projects\/(.+)$/);

  const screen = projectMatch ? (
    <ProjectDetail id={projectMatch[1]!} />
  ) : route === "/inbox" ? (
    <Inbox />
  ) : route === "/board" ? (
    <Board />
  ) : route === "/review" ? (
    <Review />
  ) : route === "/projects" ? (
    <Projects />
  ) : (
    <Home />
  );

  return (
    <TaskDrawerProvider taskId={openTaskId} backgroundRoute={route}>
      {/* ボードは列を横に並べるので画面幅いっぱいに使う */}
      <div className={`mx-auto min-h-dvh px-4 ${route === "/board" ? "max-w-none" : "max-w-2xl"} pt-[max(1rem,env(safe-area-inset-top))] pb-16`}>
        <Header route={route} />
        <div className="mt-4 mb-6">
          <QuickAdd />
        </div>
        <main>{screen}</main>
      </div>
      <ErrorToast />
    </TaskDrawerProvider>
  );
}

function Header({ route }: { route: string }) {
  const { data: inbox } = useInbox();
  const { data: review } = useInReview();
  const tabs = [
    { path: "/", label: "今日" },
    { path: "/inbox", label: "Inbox", count: inbox?.length },
    { path: "/board", label: "ボード" },
    { path: "/review", label: "レビュー", count: review?.length },
    { path: "/projects", label: "プロジェクト" },
  ];
  const active = (path: string) => (path === "/" ? route === "/" : route.startsWith(path));

  return (
    <header className="flex items-center justify-between gap-3">
      <a href={href("/")} className="text-lg font-semibold tracking-tight">
        Entwurf
      </a>
      <nav className="-mr-2 flex overflow-x-auto">
        {tabs.map((t) => (
          <a
            key={t.path}
            href={href(t.path)}
            className={`flex items-center gap-1 rounded-md px-2.5 py-1.5 text-sm whitespace-nowrap ${active(t.path) ? "bg-surface font-medium shadow-sm" : "text-muted hover:text-ink"}`}
          >
            {t.label}
            {!!t.count && <span className="rounded-full bg-user px-1.5 text-[11px] leading-4 text-surface">{t.count}</span>}
          </a>
        ))}
      </nav>
    </header>
  );
}

// 落とし先以外にファイルを落としたとき、ブラウザがそのファイルを開いて画面を離れないようにする
function usePreventFileNavigation() {
  useEffect(() => {
    const prevent = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
    };
    window.addEventListener("dragover", prevent);
    window.addEventListener("drop", prevent);
    return () => {
      window.removeEventListener("dragover", prevent);
      window.removeEventListener("drop", prevent);
    };
  }, []);
}

function ErrorToast() {
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const onError = (e: Event) => {
      setMessage((e as CustomEvent<string>).detail);
      clearTimeout(timer);
      timer = setTimeout(() => setMessage(null), 4000);
    };
    window.addEventListener(ERROR_EVENT, onError);
    return () => window.removeEventListener(ERROR_EVENT, onError);
  }, []);
  if (!message) return null;
  return (
    <div className="fixed inset-x-4 bottom-[max(1rem,env(safe-area-inset-bottom))] z-40 mx-auto max-w-md rounded-lg bg-ink px-4 py-3 text-sm text-bg shadow-lg">
      {message}
    </div>
  );
}
