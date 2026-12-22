import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

class FakeClient extends EventEmitter {
    connected = false;
    subscribe = vi.fn();
    unsubscribe = vi.fn();
    end = vi.fn();
}

const mqtt = vi.hoisted(() => ({ connect: vi.fn() }));
vi.mock("mqtt", () => ({ default: mqtt }));

const { live } = await import("./connection");

const login = (n: number) => ({ username: `web-${n}`, password: "pw", clientId: `web-${n}` });
const signedOut = new Error("signed out");

const source = {
    create: vi.fn(),
    renew: vi.fn(),
    isSignedOut: (error: unknown) => error === signedOut,
};

const clients: FakeClient[] = [];
const usernames = () => mqtt.connect.mock.calls.map(([, options]) => options.username);

async function connected() {
    live.open(source);
    await vi.advanceTimersByTimeAsync(0);
    clients.at(-1)!.emit("connect");
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("location", { protocol: "https:", host: "portal.example" });
    clients.length = 0;
    mqtt.connect.mockReset().mockImplementation(() => {
        clients.push(new FakeClient());
        return clients.at(-1);
    });
    let n = 0;
    source.create.mockReset().mockImplementation(async () => login(++n));
    source.renew.mockReset().mockResolvedValue("renewed");
});

afterEach(async () => {
    // Forget the login, which outlives `close` on purpose.
    source.renew.mockResolvedValue("ended");
    live.open(source);
    await vi.advanceTimersByTimeAsync(60_000);
    live.close();
    vi.useRealTimers();
});

it("connects with its own login and renews it", async () => {
    await connected();
    expect(live.getSnapshot().broker).toBe("connected");
    expect(mqtt.connect.mock.calls[0]?.[0]).toBe("wss://portal.example/pit-wall/mqtt");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(source.renew.mock.calls).toEqual([["web-1"], ["web-1"]]);
});

it("keeps the login when only the connection broke", async () => {
    await connected();
    clients[0]!.emit("close");
    expect(live.getSnapshot().broker).toBe("reconnecting");
    await vi.advanceTimersByTimeAsync(1000);
    expect(usernames()).toEqual(["web-1", "web-1"]);
});

it("gets a new login when the broker refuses or ends the old one", async () => {
    await connected();
    clients[0]!.emit("disconnect", { reasonCode: 152 });
    clients[0]!.emit("close");
    await vi.advanceTimersByTimeAsync(1000);
    clients[1]!.emit("error", Object.assign(new Error("refused"), { code: 135 }));
    clients[1]!.emit("close");
    await vi.advanceTimersByTimeAsync(1000);
    expect(usernames()).toEqual(["web-1", "web-2", "web-3"]);
});

it("tries again while the portal can't provide a login", async () => {
    source.create.mockRejectedValueOnce(new Error("503"));
    live.open(source);
    await vi.advanceTimersByTimeAsync(0);
    expect(live.getSnapshot().broker).toBe("offline");
    await vi.advanceTimersByTimeAsync(3000);
    expect(usernames()).toEqual(["web-1"]);
});

it("stops when the user is signed out", async () => {
    await connected();
    source.renew.mockRejectedValue(signedOut);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(live.getSnapshot().broker).toBe("signed-out");
    expect(clients[0]!.end).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(mqtt.connect).toHaveBeenCalledTimes(1);
});

it("does not connect after the page was left", async () => {
    live.open(source);
    live.close();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mqtt.connect).not.toHaveBeenCalled();
});
