import { z } from "zod";

import { ROLE_LABELS } from "~/components/role-badges";

const roles = z.array(z.enum(["DRIVER", "ENGINEER", "ADMIN"]));
const keyChange = z.object({ name: z.string(), key: z.string(), kart: z.string().optional() });
const nicknames = z.object({ from: z.string().nullable(), to: z.string().nullable() });
const approval = z.object({ action: z.literal("ENGINEERING_MODE"), kart: z.string() });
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
        case "key.link":
        case "key.unlink": {
            const change = keyChange.safeParse(details);
            if (!change.success) break;
            const { name, key, kart } = change.data;
            const what = action === "key.link" ? "linked" : "unlinked";
            return `Key ${what}: ${name} (${key})${kart ? `, tapped on ${kart}` : ""}`;
        }
        case "profile.nickname": {
            const change = nicknames.safeParse(details);
            if (!change.success) break;
            const { from, to } = change.data;
            return `Nickname: ${from ?? "none"} → ${to ?? "none"}`;
        }
        case "profile.picture":
            return "Picture changed";
        case "profile.picture_removed":
            return "Picture removed";
        case "kart.approve": {
            const approved = approval.safeParse(details);
            if (!approved.success) break;
            return `Approved engineering mode on ${approved.data.kart} with their key`;
        }
        case "user.deactivate":
            return "Account deactivated";
        case "user.reactivate":
            return "Account reactivated";
    }
    return `${action} ${JSON.stringify(details)}`;
}
