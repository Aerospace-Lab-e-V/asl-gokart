export function Stat({
    title,
    unit,
    detail,
    children,
}: {
    title: string;
    unit?: string;
    detail?: string;
    children: React.ReactNode;
}) {
    return (
        <div role="group" aria-label={title} className="bg-card rounded-lg border px-4 py-3">
            <div className="text-muted-foreground text-sm">{title}</div>
            <div className="text-2xl font-semibold tabular-nums sm:text-3xl">
                {children}
                {unit && (
                    <span className="text-muted-foreground ml-1 text-base font-normal">{unit}</span>
                )}
            </div>
            {detail && <div className="text-muted-foreground text-sm tabular-nums">{detail}</div>}
        </div>
    );
}
