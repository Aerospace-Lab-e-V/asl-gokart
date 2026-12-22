/**
 * Chart colours (canvas cannot read Tailwind classes). Categorical slots in fixed
 * order, validated for colour-vision deficiency; light and dark steps of the same hues.
 */
export const CHART_COLORS: Record<
    "light" | "dark",
    { series: readonly string[]; text: string; muted: string; grid: string }
> = {
    light: {
        series: ["#2a78d6", "#eb6834", "#1baf7a", "#eda100"],
        text: "#52514e",
        muted: "#898781",
        grid: "#e1e0d9",
    },
    dark: {
        series: ["#3987e5", "#d95926", "#199e70", "#c98500"],
        text: "#c3c2b7",
        muted: "#898781",
        grid: "#2c2c2a",
    },
};
