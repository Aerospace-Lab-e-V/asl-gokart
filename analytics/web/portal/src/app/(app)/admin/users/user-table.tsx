"use client";

import Link from "next/link";
import { toast } from "sonner";

import { ROLE_LABELS } from "~/components/role-badges";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
    AlertDialogTrigger,
} from "~/components/ui/alert-dialog";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "~/components/ui/table";
import { api, type RouterOutputs } from "~/trpc/react";

type User = RouterOutputs["admin"]["users"][number];

const ASSIGNABLE = ["ENGINEER", "ADMIN"] as const;

export function UserTable({ viewerId }: { viewerId: string }) {
    const [users] = api.admin.users.useSuspenseQuery();
    return (
        <Table>
            <TableHeader>
                <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>E-mail</TableHead>
                    {ASSIGNABLE.map((role) => (
                        <TableHead key={role}>{ROLE_LABELS[role]}</TableHead>
                    ))}
                    <TableHead>
                        <span className="sr-only">Account</span>
                    </TableHead>
                </TableRow>
            </TableHeader>
            <TableBody>
                {users.map((user) => (
                    <UserRow key={user.id} user={user} isViewer={user.id === viewerId} />
                ))}
            </TableBody>
        </Table>
    );
}

function UserRow({ user, isViewer }: { user: User; isViewer: boolean }) {
    const utils = api.useUtils();
    const options = {
        onError: (error: { message: string }) => toast.error(error.message),
        onSettled: () => utils.admin.users.invalidate(),
    };
    const setRoles = api.admin.setRoles.useMutation(options);
    const setActive = api.admin.setActive.useMutation(options);
    const pending = setRoles.isPending || setActive.isPending;
    const active = user.deactivatedAt === null;

    const toggleRole = (role: (typeof ASSIGNABLE)[number], on: boolean) =>
        setRoles.mutate({
            userId: user.id,
            roles: ASSIGNABLE.filter((r) => (r === role ? on : user.roles.includes(r))),
        });

    return (
        <TableRow className={active ? undefined : "text-muted-foreground"}>
            <TableCell className="font-medium">
                <Link
                    href={`/admin/users/${user.id}`}
                    className="underline-offset-4 hover:underline"
                >
                    {user.name}
                </Link>
                {isViewer && <span className="text-muted-foreground font-normal"> (you)</span>}
                {!active && (
                    <Badge variant="outline" className="ml-2">
                        Deactivated
                    </Badge>
                )}
            </TableCell>
            <TableCell>{user.email}</TableCell>
            {ASSIGNABLE.map((role) => (
                <TableCell key={role}>
                    <Checkbox
                        aria-label={`${user.name}: ${ROLE_LABELS[role]}`}
                        checked={user.roles.includes(role)}
                        // Admins can't lock themselves out; the server refuses it as well.
                        disabled={pending || (isViewer && role === "ADMIN")}
                        onCheckedChange={(checked) => toggleRole(role, checked === true)}
                    />
                </TableCell>
            ))}
            <TableCell className="text-right">
                {!isViewer &&
                    (active ? (
                        <DeactivateButton
                            name={user.name}
                            disabled={pending}
                            onConfirm={() => setActive.mutate({ userId: user.id, active: false })}
                        />
                    ) : (
                        <Button
                            variant="outline"
                            size="sm"
                            disabled={pending}
                            onClick={() => setActive.mutate({ userId: user.id, active: true })}
                        >
                            Reactivate
                        </Button>
                    ))}
            </TableCell>
        </TableRow>
    );
}

function DeactivateButton({
    name,
    disabled,
    onConfirm,
}: {
    name: string;
    disabled: boolean;
    onConfirm: () => void;
}) {
    return (
        <AlertDialog>
            <AlertDialogTrigger asChild>
                <Button variant="outline" size="sm" disabled={disabled}>
                    Deactivate
                </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>Deactivate {name}?</AlertDialogTitle>
                    <AlertDialogDescription>
                        They are signed out now, also on a kart, and can&apos;t sign in again until
                        an admin reactivates the account. Their data stays.
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction onClick={onConfirm}>Deactivate</AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}
