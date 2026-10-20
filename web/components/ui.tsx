import type { ButtonHTMLAttributes, ReactNode } from "react";

type Variant = "primary" | "secondary" | "ghost" | "agent" | "danger";

const VARIANT: Record<Variant, string> = {
  primary: "bg-user text-surface hover:opacity-90",
  agent: "bg-agent text-surface hover:opacity-90",
  secondary: "border border-line bg-surface hover:bg-sunken",
  ghost: "text-muted hover:bg-sunken hover:text-ink",
  danger: "text-danger hover:bg-sunken",
};

export function Button({
  variant = "secondary",
  size = "md",
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "sm" | "md" }) {
  const sizing = size === "sm" ? "h-7 px-2.5 text-xs" : "h-9 px-3.5 text-sm";
  return (
    <button
      type="button"
      className={`inline-flex shrink-0 items-center justify-center gap-1 rounded-md font-medium whitespace-nowrap transition disabled:cursor-not-allowed disabled:opacity-40 ${sizing} ${VARIANT[variant]} ${className}`}
      {...props}
    />
  );
}

export function Section({
  title,
  count,
  action,
  children,
}: {
  title: string;
  count?: number;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="space-y-2">
      <div className="flex items-baseline justify-between gap-2 px-1">
        <h2 className="text-xs font-semibold tracking-wider text-muted uppercase">
          {title}
          {count !== undefined && <span className="ml-1.5 font-normal">{count}</span>}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-lg border border-dashed border-line px-4 py-6 text-center text-sm text-muted">
      {children}
    </p>
  );
}

export function Badge({ tone = "neutral", children }: { tone?: "neutral" | "user" | "agent" | "warn"; children: ReactNode }) {
  const tones = {
    neutral: "bg-sunken text-muted",
    user: "bg-user-soft text-user",
    agent: "bg-agent-soft text-agent",
    warn: "bg-warn-soft text-warn",
  };
  return (
    <span className={`inline-flex items-center rounded px-1.5 py-0.5 text-[11px] leading-none font-medium whitespace-nowrap ${tones[tone]}`}>
      {children}
    </span>
  );
}

export const inputClass =
  "w-full rounded-md border border-line bg-surface px-3 py-2 text-sm outline-none placeholder:text-muted focus:border-user";

export function Loading() {
  return <p className="px-1 py-6 text-sm text-muted">読み込み中…</p>;
}
