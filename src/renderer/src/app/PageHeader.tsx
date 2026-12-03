import type { ReactNode } from 'react';

export function PageHeader({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children?: ReactNode;
}) {
  return (
    <header className="flex shrink-0 items-center gap-4 border-b border-line px-4 py-3">
      <div className="min-w-0 flex-1">
        <h1 className="text-[16px] font-semibold leading-tight">{title}</h1>
        <p className="mt-0.5 truncate text-[12.5px] text-muted">{subtitle}</p>
      </div>
      {children}
    </header>
  );
}
