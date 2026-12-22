// Stop right away if a setting is missing or wrong, instead of failing at the first request.
try {
    await import("~/env");
} catch (error) {
    console.error(error);
    process.exit(1);
}

export {};
