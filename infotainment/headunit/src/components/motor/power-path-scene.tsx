import React, { useEffect, useRef } from "react";
import * as THREE from "three";
import { PowerPath, type SceneInput } from "@/components/motor/scene/power-path";
import { useIsDark } from "@/hooks/use-is-dark";
import log from "@/lib/logger";
import { readSignal, useSignals } from "@/stores/signals";

const readInput = (): SceneInput => ({
    contactors: readSignal("drive.relay_1"),
    flow: readSignal("drive.flow_state"),
    current: readSignal("battery.current"),
    rpmLeft: readSignal("drive.rpm_left"),
    rpmRight: readSignal("drive.rpm_right"),
    soc: readSignal("battery.soc"),
    reverse: readSignal("drive.reverse"),
});

/** Longest step the animation takes, so it does not jump after a pause. */
const MAX_STEP_S = 0.05;

/**
 * Live 3D picture of the power path. Signals go straight to the scene, without React. Frames are only drawn while
 * something in the picture moves: a kart standing still costs the Pi no GPU time.
 */
const PowerPathScene = () => {
    const ref = useRef<HTMLDivElement>(null);
    const theme = useIsDark() ? "dark" : "light";

    useEffect(() => {
        const host = ref.current;
        if (!host) return;
        let renderer: THREE.WebGLRenderer;
        try {
            renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
        } catch (err) {
            // Only the picture is lost, the controls and readouts are not part of it.
            log.error("[power-path] No WebGL, the motor page has no picture:", err);
            return;
        }
        const canvas = renderer.domElement;
        canvas.className = "absolute inset-0";
        host.appendChild(canvas);
        const path = new PowerPath(theme, window.matchMedia("(prefers-reduced-motion: reduce)").matches);

        let frame = 0;
        let last = 0;
        const draw = (now: number) => {
            const dt = last ? Math.min((now - last) / 1000, MAX_STEP_S) : 0;
            const moving = path.update(dt);
            renderer.render(path.scene, path.camera);
            last = moving ? now : 0;
            frame = moving ? requestAnimationFrame(draw) : 0;
        };
        const wake = () => {
            if (!frame) frame = requestAnimationFrame(draw);
        };

        let shown = "";
        const sync = () => {
            const input = readInput();
            const key = JSON.stringify(input);
            if (key === shown) return;
            shown = key;
            path.set(input);
            wake();
        };
        sync();
        const unsubscribe = useSignals.subscribe(sync);

        const resizeObserver = new ResizeObserver(() => {
            const { clientWidth: w, clientHeight: h } = host;
            if (!w || !h) return;
            renderer.setSize(w, h);
            path.resize(w / h);
            wake();
        });
        resizeObserver.observe(host);
        canvas.addEventListener("webglcontextrestored", wake);

        return () => {
            cancelAnimationFrame(frame);
            unsubscribe();
            resizeObserver.disconnect();
            path.dispose();
            renderer.dispose();
            renderer.forceContextLoss();
            canvas.remove();
        };
    }, [theme]);

    return <div ref={ref} aria-hidden className="absolute inset-0" />;
};

export default PowerPathScene;
