/** A titled box around a chart, a table or the map. */
export function Panel({
    title,
    aside,
    children,
}: {
    title: React.ReactNode;
    aside?: React.ReactNode;
    children: React.ReactNode;
}) {
    return (
        <section className="bg-card space-y-2 rounded-lg border p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-sm font-medium">{title}</h2>
                {aside}
            </div>
            {children}
        </section>
    );
}
