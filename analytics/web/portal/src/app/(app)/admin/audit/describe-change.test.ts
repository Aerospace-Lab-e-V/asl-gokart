import { expect, it } from "vitest";

import { describeChange } from "./describe-change";

it("says which roles were added and removed", () => {
    const details = { from: ["DRIVER", "ADMIN"], to: ["DRIVER", "ENGINEER"] };
    expect(describeChange("user.roles", details)).toBe("Role added: Engineer. Role removed: Admin");
});

it("shows actions it doesn't know", () => {
    expect(describeChange("key.link", { key: "blue" })).toBe('key.link {"key":"blue"}');
});
