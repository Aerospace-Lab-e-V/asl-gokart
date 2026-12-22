import { RoleBadges } from "~/components/role-badges";
import { env } from "~/env";
import { requireViewer } from "~/server/auth/viewer";

export default async function HomePage() {
    const viewer = await requireViewer();
    return (
        <div className="space-y-6">
            <h1 className="text-2xl font-semibold">Hello, {viewer.name}</h1>
            <dl className="grid max-w-md grid-cols-[auto_1fr] items-center gap-x-6 gap-y-3">
                <dt className="text-muted-foreground">Your roles</dt>
                <dd>
                    <RoleBadges roles={viewer.roles} />
                </dd>
                <dt className="text-muted-foreground">E-mail</dt>
                <dd>{viewer.email}</dd>
            </dl>
            {env.GRAFANA_ROOT_URL && (
                <p>
                    <a href={env.GRAFANA_ROOT_URL} className="underline underline-offset-4">
                        Open Grafana
                    </a>{" "}
                    for dashboards and past sessions.
                </p>
            )}
        </div>
    );
}
