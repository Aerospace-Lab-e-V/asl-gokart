import { z } from "zod";

import { ROLE_LABELS } from "~/components/role-badges";

const roles = z.array(z.enum(["DRIVER", "ENGINEER", "ADMIN"]));
const roleChange = z.object({ from: roles, to: roles });

/** An audit log entry in words. Unknown actions are shown as they are, never hidden. */
export function describeChange(action: string, details: unknown): string {
    switch (action) {
        case "user.roles": {
            const change = roleChange.safeParse(details);
            if (!change.success) break;
            const { from, to } = change.data;
            const added = to.filter((role) => !from.includes(role)).map((r) => ROLE_LABELS[r]);
            const removed = from.filter((role) => !to.includes(role)).map((r) => ROLE_LABELS[r]);
            return [
                added.length > 0 && `Role added: ${added.join(", ")}`,
                removed.length > 0 && `Role removed: ${removed.join(", ")}`,
            ]
                .filter(Boolean)
                .join(". ");
        }
        case "user.deactivate":
            return "Account deactivated";
        case "user.reactivate":
            return "Account reactivated";
    }
    return `${action} ${JSON.stringify(details)}`;
}
