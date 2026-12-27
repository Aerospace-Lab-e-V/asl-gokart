import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { SOC_LOW_PCT, SOC_WARN_PCT } from "@/data/battery-config";
import { flowStrength, pathState, visibleRevPerSecond, type PathInput } from "@/lib/motor/power-path";
import { buildHubMotor, MOTOR_RADIUS } from "./hub-motor";
import { cableLight, charge, energyUniforms, glass, PALETTE, ringGlow, type PathPalette } from "./materials";

/*
 * Battery, main contactors, controllers and hub motors as one circuit, 100 px per scene unit. The right side is
 * built once and mirrored to the left, which also makes the wheels turn the way they do on the kart.
 */

export interface SceneInput extends PathInput {
    current: number | null;
    soc: number | null;
    /** drive.reverse */
    reverse: number | null;
}

/** Scene units shown across the stage; the readouts below line up with MOTOR_X. */
export const STAGE_WIDTH = 9.44;
export const MOTOR_X = 3.3;

const BATTERY = { w: 1, h: 2, d: 0.6 };
const BATTERY_EDGE = BATTERY.w / 2;
const CONTACTOR = { from: 0.8, to: 1.27 };
const CONTROLLER = { x: 1.65, w: 0.4, h: 0.66, d: 0.4 };
/** Blade angle with the contactor open. */
const OPEN_ANGLE = 0.7;
/** Behind the coils, so the cable is seen through the glass on its way to the axle. */
const CABLE_BEHIND_Z = -0.42;
/** Lit distance while the contactors are open: the light fades out at the gap. */
const REVEAL_OFF = CONTACTOR.from - BATTERY_EDGE + 0.12;
/** Lit distance at which the light has reached the motor's edge, and past its axle. */
const REVEAL_MOTOR = MOTOR_X - MOTOR_RADIUS - BATTERY_EDGE;
const REVEAL_FULL = 4;
/** Units per second the light runs into the motors after the contactors close. */
const REVEAL_SPEED = 5;

const FOV = 18;

/** Moves `from` towards `to`, about 95 % of the way after 3 `tau` seconds, and lands exactly on it. */
const ease = (from: number, to: number, dt: number, tau: number) => {
    const next = to + (from - to) * Math.exp(-dt / tau);
    return Math.abs(next - to) < 0.002 ? to : next;
};

/** Sets uv.x to the distance from the battery, for the light in the cable. */
function measure(geometry: THREE.BufferGeometry, from: number, length: number): THREE.BufferGeometry {
    const uv = geometry.getAttribute("uv");
    for (let i = 0; i < uv.count; i++) uv.setX(i, from + uv.getX(i) * length);
    return geometry;
}

export class PowerPath {
    readonly scene = new THREE.Scene();
    readonly camera = new THREE.PerspectiveCamera(FOV, 1, 1, 100);

    private readonly palette: PathPalette;
    private readonly energy = energyUniforms();
    private readonly flash = { uMotor: { value: 0 }, uPulse: { value: 0 } };
    private readonly blades: THREE.Object3D[] = [];
    private readonly arrows: THREE.Object3D[] = [];
    private readonly rotors: { left: THREE.Object3D; right: THREE.Object3D };
    private readonly chargeMaterial = charge();
    private readonly driveColor: THREE.Color;
    private readonly regenColor: THREE.Color;
    private readonly driveHot: THREE.Color;
    private readonly regenHot: THREE.Color;

    private input: SceneInput = { contactors: null, flow: null, current: null, rpmLeft: null, rpmRight: null, soc: null, reverse: null };
    private blade = OPEN_ANGLE;
    private spin = { left: 0, right: 0 };
    /** The first input is shown as it is, not animated in. */
    private settled = false;

    constructor(theme: "dark" | "light", private readonly reducedMotion: boolean) {
        this.palette = PALETTE[theme];
        this.driveColor = new THREE.Color(this.palette.drive);
        this.regenColor = new THREE.Color(this.palette.regen);
        this.driveHot = new THREE.Color(this.palette.hot.drive);
        this.regenHot = new THREE.Color(this.palette.hot.regen);
        this.energy.uEnergy.value.copy(this.driveColor);
        this.energy.uHot.value.copy(this.driveHot);

        const right = this.buildSide();
        const left = this.buildSide();
        left.side.scale.x = -1;
        this.rotors = { left: left.rotor, right: right.rotor };
        this.scene.add(this.buildBattery(), left.side, right.side);
    }

    /** Fits STAGE_WIDTH to a canvas of this shape. */
    resize(aspect: number): void {
        this.camera.aspect = aspect;
        this.camera.position.set(0, 0.35, STAGE_WIDTH / aspect / 2 / Math.tan((FOV * Math.PI) / 360));
        this.camera.lookAt(0, 0, 0);
        this.camera.updateProjectionMatrix();
    }

    set(input: SceneInput): void {
        this.input = input;
    }

    /** Advances the picture by `dt` seconds. False once nothing moves any more, so no further frame is needed. */
    update(dt: number): boolean {
        const { energy: e, input } = this;
        const state = pathState(input);
        const strength = flowStrength(state, input.current);
        const closed = input.contactors === 1;
        const flowing = state === "driving" || state === "regen";
        // A long step lands every eased value on its target.
        const t = this.settled ? dt : 1000;
        let moving = !this.settled;
        this.settled = true;

        const to = (value: number, target: number, tau: number) => {
            const next = ease(value, target, t, tau);
            if (next !== target) moving = true;
            return next;
        };

        // Contactor blade: snaps shut, and only then does the light run on.
        const wasOpen = this.blade > 0;
        this.blade = to(this.blade, closed ? 0 : OPEN_ANGLE, closed ? 0.045 : 0.09);
        for (const blade of this.blades) blade.rotation.z = this.blade;
        if (wasOpen && this.blade === 0 && t === dt && !this.reducedMotion) this.flash.uMotor.value = 3;
        this.flash.uMotor.value = to(this.flash.uMotor.value, 0, 0.16);

        const revealTo = closed ? REVEAL_FULL : input.contactors === null ? 0 : REVEAL_OFF;
        const reveal = e.uReveal.value;
        if (revealTo < reveal || this.reducedMotion) e.uReveal.value = revealTo;
        else if (this.blade === 0 || !closed) e.uReveal.value = Math.min(revealTo, reveal + REVEAL_SPEED * t);
        if (e.uReveal.value !== revealTo) moving = true;

        // The flow fades out before it turns around.
        const dir = state === "regen" ? -1 : 1;
        const turningAround = flowing && dir !== e.uDir.value && e.uPulse.value > 0 && t === dt;
        e.uPulse.value = to(e.uPulse.value, flowing && !turningAround ? 0.4 + 0.6 * strength : 0, turningAround ? 0.05 : 0.25);
        if (flowing && !turningAround) e.uDir.value = dir;
        if (turningAround) moving = true;
        const regen = e.uPulse.value > 0 && e.uDir.value === -1;
        e.uEnergy.value.copy(regen ? this.regenColor : this.driveColor);
        e.uHot.value.copy(regen ? this.regenHot : this.driveHot);

        e.uGlow.value = to(e.uGlow.value, flowing ? 0.34 : 0.5, 0.25);
        const powered = e.uReveal.value > REVEAL_MOTOR;
        e.uMotor.value = to(e.uMotor.value, powered ? (flowing ? 0.5 + 0.5 * strength : 0.42) : 0, 0.2);

        for (const arrow of this.arrows) {
            arrow.visible = this.reducedMotion && flowing;
            arrow.rotation.z = (-e.uDir.value * Math.PI) / 2;
        }
        if (!this.reducedMotion) {
            if (e.uPulse.value > 0) {
                e.uPhase.value += (0.9 + 2.8 * strength) * dt;
                moving = true;
            }
            const forwards = input.reverse === 1 ? 1 : -1;
            this.spin.left = to(this.spin.left, forwards * visibleRevPerSecond(input.rpmLeft), 0.15);
            this.spin.right = to(this.spin.right, forwards * visibleRevPerSecond(input.rpmRight), 0.15);
            if (this.spin.left || this.spin.right) moving = true;
            this.rotors.left.rotation.z += this.spin.left * Math.PI * 2 * dt;
            this.rotors.right.rotation.z += this.spin.right * Math.PI * 2 * dt;
            // The stator field runs ahead of the rotor it pulls along.
            e.uField.value += ((this.spin.left + this.spin.right) / 2) * Math.PI * 4 * dt;
        }

        const soc = input.soc ?? 0;
        const u = this.chargeMaterial.uniforms;
        u.uLevel.value = to(u.uLevel.value, soc / 100, 0.2);
        u.uColor.value.set(input.soc === null || soc > SOC_WARN_PCT ? this.palette.glass : soc > SOC_LOW_PCT ? this.palette.warn : this.palette.low);
        return moving;
    }

    dispose(): void {
        this.scene.traverse((o) => {
            if (!(o instanceof THREE.Mesh)) return;
            o.geometry.dispose();
            (o.material as THREE.Material).dispose();
            if (o instanceof THREE.InstancedMesh) o.dispose();
        });
    }

    private buildBattery(): THREE.Group {
        const group = new THREE.Group();
        // Not part of the motors' glow, so its glass keeps its own colour.
        const still = energyUniforms();
        const { w, h, d } = BATTERY;
        const inner = h - 0.16;
        this.chargeMaterial.uniforms.uHeight.value = inner;
        const top = new THREE.Mesh(new RoundedBoxGeometry(0.42, 0.12, 0.3, 3, 0.04), glass(this.palette, still, { face: 0.3, rim: 0.5 }));
        top.position.y = h / 2 + 0.07;
        group.add(
            new THREE.Mesh(new RoundedBoxGeometry(w - 0.16, inner, d - 0.16, 4, 0.1), this.chargeMaterial),
            new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 6, 0.17), glass(this.palette, still, { face: 0.05, rim: 1 })),
            top
        );
        return group;
    }

    /** The right side: cable, contactor, controller, motor. */
    private buildSide(): { side: THREE.Group; rotor: THREE.Object3D } {
        const side = new THREE.Group();
        const { palette, energy } = this;
        const core = cableLight(palette, energy);
        const halo = cableLight(palette, energy, true);
        const tube = glass(palette, energy, { face: 0.06, rim: 0.6, tint: 0.3 });
        const solid = glass(palette, energy, { face: 0.35, rim: 0.6, tint: 0.3 });

        /** Glass tube with its light along `curve`, `from` units along the path. */
        const cable = (curve: THREE.Curve<THREE.Vector3>, from: number, segments: number) => {
            const length = curve.getLength();
            const part = (radius: number, material: THREE.Material, order: number) => {
                const mesh = new THREE.Mesh(measure(new THREE.TubeGeometry(curve, segments, radius, 12), from, length), material);
                mesh.renderOrder = order;
                return mesh;
            };
            const group = new THREE.Group();
            group.add(part(0.3, halo, -2), part(0.06, core, -1), part(0.115, tube, 0));
            return group;
        };
        const straight = (a: number, b: number) => new THREE.LineCurve3(new THREE.Vector3(a, 0, 0), new THREE.Vector3(b, 0, 0));

        side.add(cable(straight(BATTERY_EDGE - 0.05, CONTACTOR.from), -0.05, 1));

        // The blade turns about its battery end, like a knife switch.
        const blade = cable(straight(0, CONTACTOR.to - CONTACTOR.from), CONTACTOR.from - BATTERY_EDGE, 1);
        blade.position.x = CONTACTOR.from;
        this.blades.push(blade);
        side.add(blade);
        for (const x of [CONTACTOR.from, CONTACTOR.to]) {
            const terminal = new THREE.Mesh(new RoundedBoxGeometry(0.1, 0.36, 0.36, 3, 0.04), solid);
            terminal.position.x = x;
            side.add(terminal);
        }
        const flash = new THREE.Mesh(new THREE.CircleGeometry(0.6, 32), ringGlow(palette, { ...energy, ...this.flash }, 0, 0.2));
        flash.position.set(CONTACTOR.to, 0, 0.2);
        side.add(flash);

        const controller = new THREE.Mesh(new RoundedBoxGeometry(CONTROLLER.w, CONTROLLER.h, CONTROLLER.d, 4, 0.07), glass(palette, energy, { face: 0.09, rim: 0.8, tint: 0.4 }));
        controller.position.x = CONTROLLER.x;
        side.add(controller);
        for (const y of [-0.2, -0.12, 0.12, 0.2]) {
            const fin = new THREE.Mesh(new THREE.BoxGeometry(CONTROLLER.w - 0.12, 0.018, 0.02), solid);
            fin.position.set(CONTROLLER.x, y, CONTROLLER.d / 2);
            side.add(fin);
        }

        side.add(
            cable(
                new THREE.CatmullRomCurve3([
                    new THREE.Vector3(CONTACTOR.to, 0, 0),
                    new THREE.Vector3(CONTROLLER.x, 0, 0),
                    new THREE.Vector3(MOTOR_X - MOTOR_RADIUS - 0.05, 0, -0.1),
                    new THREE.Vector3(MOTOR_X - 0.9, 0, CABLE_BEHIND_Z),
                    new THREE.Vector3(MOTOR_X, 0, CABLE_BEHIND_Z),
                ]),
                CONTACTOR.to - BATTERY_EDGE,
                48
            )
        );

        // Reduced motion: a still arrow instead of running pulses.
        const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.26, 20), new THREE.MeshBasicMaterial({ color: palette.glass }));
        arrow.position.set((CONTACTOR.from + CONTACTOR.to) / 2, 0, 0.2);
        arrow.visible = false;
        this.arrows.push(arrow);
        side.add(arrow);

        const { group, rotor } = buildHubMotor(palette, energy);
        group.position.x = MOTOR_X;
        group.rotation.y = 0.38;
        side.add(group);
        return { side, rotor };
    }
}
