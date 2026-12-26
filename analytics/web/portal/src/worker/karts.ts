import { create, fromBinary, toBinary } from "@bufbuild/protobuf";
import { z } from "zod";

import {
    Action,
    DriverEventSchema,
    DriverResultSchema,
    ProfileAckSchema,
    ProfileSchema,
    RefusedReason,
    Role as RoleMessage,
    SignOutReason,
} from "~/gen/commands_pb";
import { initialsColor } from "~/lib/initials";
import type { Db } from "~/server/db";
import type { DriveEnd, Role } from "~/server/db/schema";
import { approveWithKey, type ApprovableAction } from "~/server/drivers/approvals";
import {
    confirmActive,
    kartDriver,
    kartsWithOpenDrives,
    reportEnded,
    requestSignIn,
} from "~/server/drivers/drives";
import type { WorkerNotice } from "~/server/drivers/notify";

/** Subscriptions; the broker lets nobody else read them. */
export const DRIVER_TOPICS = ["kart/+/driver", "kart/+/cmd/ack"];

export type Publish = (
    topic: string,
    payload: Uint8Array,
    options: { retain: boolean }
) => Promise<void>;

/** Everything the worker does for the karts, without the connections it needs for that. */
export class Karts {
    constructor(
        private readonly db: Db,
        private readonly publish: Publish,
        private readonly portalUrl: string
    ) {}

    /** Karts answer with whatever they know better, see `commands.proto`. */
    async publishAll(): Promise<void> {
        for (const kartId of await kartsWithOpenDrives(this.db)) await this.publishDriver(kartId);
    }

    async onNotice(notice: WorkerNotice): Promise<void> {
        if (notice.type === "driver") return this.publishDriver(notice.kartId);
        await this.answer(notice.kartId, notice.signInId, {
            case: "keyLinked",
            value: { name: notice.name },
        });
    }

    async onMessage(topic: string, payload: Uint8Array): Promise<void> {
        // The kart's ID comes from the topic, which the broker checks, never from the message.
        const [, kartId, kind] = /^kart\/([^/]+)\/(driver|cmd\/ack)$/.exec(topic) ?? [];
        if (!kartId) return;
        if (kind === "driver") await this.onDriverEvent(kartId, payload);
        else await this.onAck(kartId, payload);
    }

    private async onDriverEvent(kartId: string, payload: Uint8Array): Promise<void> {
        const { signInId, tUs, event } = fromBinary(DriverEventSchema, payload);
        const id = uuid.parse(signInId);
        if (event.case === "signOut") {
            await reportEnded(this.db, {
                kartId,
                signInId: id,
                at: tUs === 0n ? null : fromMicros(tUs),
                reason: ENDS[event.value.reason] ?? "MANUAL",
            });
            await this.publishDriver(kartId);
        } else if (event.case === "signIn") {
            const answer = await requestSignIn(this.db, {
                kartId,
                signInId: id,
                sessionId: uuid.parse(event.value.sessionId),
                keyUid: keyUid.parse(event.value.keyUid),
            });
            console.log(`${kartId}: key tapped (${answer.type})`);
            if (answer.type === "driver") {
                await this.publishDriver(kartId);
            } else if (answer.type === "deactivated") {
                await this.answer(kartId, id, {
                    case: "refused",
                    value: { reason: RefusedReason.USER_DEACTIVATED },
                });
            } else {
                const { code, expiresAt } = answer.link;
                await this.answer(kartId, id, {
                    case: "linkCode",
                    value: {
                        code,
                        url: `${this.portalUrl}/link/${code}`,
                        expiresAtS: BigInt(Math.floor(expiresAt.getTime() / 1000)),
                    },
                });
            }
        } else if (event.case === "approvalRequest") {
            const action = ACTIONS[event.value.action];
            const approver =
                action &&
                (await approveWithKey(this.db, {
                    requestId: id,
                    kartId,
                    keyUid: keyUid.parse(event.value.keyUid),
                    action,
                }));
            console.log(`${kartId}: approval ${approver ? "given" : "refused"}`);
            await this.answer(kartId, id, {
                case: "approval",
                value: { approved: !!approver, name: approver?.name },
            });
        }
    }

    private async onAck(kartId: string, payload: Uint8Array): Promise<void> {
        const { signInId, activeSinceUs } = fromBinary(ProfileAckSchema, payload);
        await confirmActive(this.db, {
            kartId,
            signInId: uuid.parse(signInId),
            since: fromMicros(activeSinceUs),
        });
    }

    /** Retained, so that the kart gets it after every reconnect. Empty: nothing to tell it. */
    private async publishDriver(kartId: string): Promise<void> {
        const current = await kartDriver(this.db, kartId);
        const payload = current
            ? toBinary(
                  ProfileSchema,
                  create(ProfileSchema, {
                      signInId: current.signInId,
                      driver: current.driver
                          ? {
                                userId: current.driver.userId,
                                name: current.driver.name,
                                roles: current.driver.roles.map((role) => ROLES[role]),
                                picture: current.driver.picture ?? undefined,
                                color: initialsColor(current.driver.userId),
                            }
                          : undefined,
                  })
              )
            : new Uint8Array();
        await this.publish(`kart/${kartId}/profile`, payload, { retain: true });
    }

    private async answer(kartId: string, signInId: string, result: Result): Promise<void> {
        const message = create(DriverResultSchema, { signInId, result });
        await this.publish(
            `kart/${kartId}/driver/result`,
            toBinary(DriverResultSchema, message),
            // Only for the headunit that is waiting right now.
            { retain: false }
        );
    }
}

type Result = NonNullable<Parameters<typeof create<typeof DriverResultSchema>>[1]>["result"];

const ROLES: Record<Role, RoleMessage> = {
    DRIVER: RoleMessage.DRIVER,
    ENGINEER: RoleMessage.ENGINEER,
    ADMIN: RoleMessage.ADMIN,
};

const ENDS: Partial<Record<SignOutReason, DriveEnd>> = {
    [SignOutReason.MANUAL]: "MANUAL",
    [SignOutReason.SWITCHED]: "SWITCHED",
    [SignOutReason.IDLE]: "IDLE",
    [SignOutReason.NOT_ACTIVE]: "POWER_OFF",
};

/** Anything else, also from a newer kart, is refused. */
const ACTIONS: Partial<Record<Action, ApprovableAction>> = {
    [Action.ENGINEERING_MODE]: "ENGINEERING_MODE",
};

const uuid = z.guid();
/** 4, 7 or 10 bytes, as ISO 14443 has them. */
const keyUid = z.string().regex(/^([0-9A-F]{8}|[0-9A-F]{14}|[0-9A-F]{20})$/);

const fromMicros = (us: bigint) => new Date(Number(us / 1000n));
