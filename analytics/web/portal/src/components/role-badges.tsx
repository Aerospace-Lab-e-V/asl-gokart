import { Badge } from "~/components/ui/badge";
import type { Role } from "~/server/db/schema";

export const ROLE_LABELS: Record<Role, string> = {
    DRIVER: "Driver",
    ENGINEER: "Engineer",
    ADMIN: "Admin",
};

export function RoleBadges({ roles }: { roles: Role[] }) {
    return (
        <span className="flex flex-wrap gap-1">
            {roles.map((role) => (
                <Badge key={role} variant={role === "ADMIN" ? "default" : "secondary"}>
                    {ROLE_LABELS[role]}
                </Badge>
            ))}
        </span>
    );
}
