"use client";

import { Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";

import { Button } from "~/components/ui/button";

export function ThemeToggle() {
    const { resolvedTheme, setTheme } = useTheme();
    return (
        <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Switch between light and dark"
            onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
        >
            {/* Chosen by CSS: the server doesn't know the theme. */}
            <Moon className="dark:hidden" />
            <Sun className="hidden dark:block" />
        </Button>
    );
}
