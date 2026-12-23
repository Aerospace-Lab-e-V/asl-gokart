/** @jest-environment node */
import { getEventListeners } from "events";
import fs from "fs";
import path from "path";

jest.mock("electron-log/main", () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

import {
    handleEvent,
    parseSse,
    startAgentStream,
    stopAgentStream,
    type SseEvent,
} from "@/main/adapters/kart-agent";
import { get, resetSignalHub } from "@/main/signal-hub";

// Written by analytics/crates/kart-agent/tests/api.rs (stream_fixture) from the agent's real SSE output.
const FIXTURE = path.resolve(
    __dirname,
    "../../../../../analytics/crates/kart-agent/tests/fixtures/stream.sse"
);
const wire = fs.readFileSync(FIXTURE, "utf8");

afterEach(() => {
    stopAgentStream();
    resetSignalHub();
});

async function until(condition: () => boolean): Promise<void> {
    for (let i = 0; i < 100 && !condition(); i++) await new Promise((r) => setTimeout(r, 20));
    expect(condition()).toBe(true);
}

test("the agent's stream fixture parses the same in any chunking", () => {
    for (const size of [1, 7, 64, wire.length]) {
        let buffer = "";
        const events: SseEvent[] = [];
        for (let i = 0; i < wire.length; i += size) {
            const parsed = parseSse(buffer + wire.slice(i, i + size));
            buffer = parsed.rest;
            events.push(...parsed.events);
        }
        expect(buffer).toBe("");
        expect(events.map((e) => e.event)).toEqual(["samples", "samples", "key", "driver"]);
    }
});

test("gps samples reach the hub with the agent's time; zone-controller signals are left to the Sero adapter", () => {
    parseSse(wire).events.forEach((e) => handleEvent(e));
    expect(get("gps.lat")).toEqual({ value: 48.59412, ts: 1792400001000, stale: false });
    expect(get("gps.satellites")?.value).toBe(9);
    expect(get("battery.voltage")).toBeUndefined();
});

test("keep-alives, unknown events and malformed frames are skipped", () => {
    const { events } = parseSse(
        ':\n\nevent: lap\ndata: {}\n\nevent: samples\ndata: {nope\n\nevent: samples\ndata: {"t_us":1,"samples":{"gps.fix":"3"}}\n\n'
    );
    expect(events).toHaveLength(3);
    expect(() => events.forEach((e) => handleEvent(e))).not.toThrow();
    expect(get("gps.fix")).toBeUndefined();
});

test("a key tap reaches its listener, a malformed one does not; so does news about the driver", async () => {
    const onKeyTap = jest.fn();
    const onDriver = jest.fn();
    handleEvent({ event: "key", data: '{"t_us":1}' }, { onKeyTap });
    handleEvent({ event: "key", data: "{nope" }, { onKeyTap });
    expect(onKeyTap).not.toHaveBeenCalled();

    globalThis.fetch = jest.fn().mockResolvedValueOnce(new Response(wire)).mockRejectedValue(new TypeError("fetch failed"));
    startAgentStream({ onKeyTap, onDriver });
    await until(() => onDriver.mock.calls.length > 0);
    expect(onKeyTap.mock.calls).toEqual([[{ t_us: 1792400001500000, usable: true }]]);
});

test("a lost connection marks the agent's signals stale and reconnects", async () => {
    const fetchMock = jest
        .fn()
        .mockResolvedValueOnce(new Response(wire))
        .mockRejectedValue(new TypeError("fetch failed"));
    globalThis.fetch = fetchMock;

    startAgentStream();
    await until(() => get("gps.lat")?.stale === true);
    expect(get("gps.lat")?.value).toBe(48.59412);
    await until(() => fetchMock.mock.calls.length >= 2);
    expect(fetchMock.mock.calls[0][0]).toBe("http://127.0.0.1:7411/v1/stream");
});

test("reconnecting does not pile up abort listeners on any signal", async () => {
    jest.useFakeTimers();
    // Like Node's fetch: adds an abort listener to the signal it is given and never removes it.
    const fetchMock = jest.fn((_url: string, init?: RequestInit) => {
        init?.signal?.addEventListener("abort", () => {});
        return Promise.reject(new TypeError("fetch failed"));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const targets = new Set<EventTarget>();
    const original = EventTarget.prototype.addEventListener;
    const spy = jest
        .spyOn(EventTarget.prototype, "addEventListener")
        .mockImplementation(function (this: EventTarget, ...args: Parameters<EventTarget["addEventListener"]>) {
            if (args[0] === "abort") targets.add(this);
            return original.apply(this, args);
        });
    try {
        startAgentStream();
        for (let i = 0; i < 20; i++) await jest.advanceTimersByTimeAsync(1000);
        expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(20);
        const most = Math.max(...[...targets].map((t) => getEventListeners(t, "abort").length));
        expect(most).toBeLessThanOrEqual(2);
    } finally {
        spy.mockRestore();
        jest.useRealTimers();
    }
});
