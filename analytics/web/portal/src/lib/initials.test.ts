import { expect, it } from "vitest";

import { initials, initialsColor } from "./initials";

it("takes the first and the last name", () => {
    expect(initials("Ada Lovelace")).toBe("AL");
    expect(initials("  karl  otto von Öttinger ")).toBe("KÖ");
    expect(initials("Ada")).toBe("A");
    expect(initials("")).toBe("");
});

it("gives a user the same readable colour every time", () => {
    const luminance = (hex: string) => {
        const [r, g, b] = [1, 3, 5].map((i) => {
            const c = parseInt(hex.slice(i, i + 2), 16) / 255;
            return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const colors = new Set(Array.from({ length: 500 }, (_, i) => initialsColor(`user-${i}`)));
    expect(colors.size).toBe(12);
    for (const color of colors) {
        expect(color).toMatch(/^#[0-9a-f]{6}$/);
        expect(1.05 / (luminance(color) + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
    expect(initialsColor("ada")).toBe(initialsColor("ada"));
});
