import { expect, it } from "vitest";

import { describeChange } from "./describe-change";

it("says which roles were added and removed", () => {
    const details = { from: ["DRIVER", "ADMIN"], to: ["DRIVER", "ENGINEER"] };
    expect(describeChange("user.roles", details)).toBe("Role added: Engineer. Role removed: Admin");
});

it("says which key was linked where", () => {
    const key = { name: "Blue chip", key: "…7280" };
    expect(describeChange("key.link", { ...key, kart: "kart-01" })).toBe(
        "Key linked: Blue chip (…7280), tapped on kart-01"
    );
    expect(describeChange("key.unlink", key)).toBe("Key unlinked: Blue chip (…7280)");
});

it("says what was approved with a key", () => {
    const details = { action: "ENGINEERING_MODE", kart: "kart-01", request: "0190" };
    expect(describeChange("kart.approve", details)).toBe(
        "Approved engineering mode on kart-01 with their key"
    );
});

it("says what changed in a profile", () => {
    const change = (from: string | null, to: string | null) =>
        describeChange("profile.nickname", { from, to });
    expect(change(null, "Countess")).toBe("Nickname: none → Countess");
    expect(change("Countess", null)).toBe("Nickname: Countess → none");
    expect(describeChange("profile.picture", {})).toBe("Picture changed");
});

it("shows actions it doesn't know", () => {
    expect(describeChange("kart.paint", { colour: "blue" })).toBe('kart.paint {"colour":"blue"}');
});
