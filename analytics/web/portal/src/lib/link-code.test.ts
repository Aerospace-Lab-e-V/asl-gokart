import { expect, it } from "vitest";

import { normalizeCode, safeNext } from "./link-code";

it("takes a code however it was typed", () => {
    for (const typed of ["ABCD-EFGH", "abcdefgh", " abcd efgh "]) {
        expect(normalizeCode(typed)).toBe("ABCD-EFGH");
    }
    expect(normalizeCode("../..")).toBe("");
});

it("only leads back to the link pages after signing in", () => {
    expect(safeNext("/link/ABCD-EFGH")).toBe("/link/ABCD-EFGH");
    expect(safeNext("/link")).toBe("/link");
    for (const other of ["//evil.example", "https://evil.example", "/link/../admin", "/", null]) {
        expect(safeNext(other)).toBeUndefined();
    }
});
