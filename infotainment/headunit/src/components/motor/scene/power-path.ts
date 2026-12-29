import * as THREE from "three";
import { flowStrength, pathState, STAGE, visibleRevPerSecond, type PathInput } from "@/lib/motor/power-path";
import { buildBatteryPack } from "./battery-pack";
import { ARM_X, BOX_FLOOR, buildBatteryBox, buildFrameSide, CONNECTOR, PANEL_Z } from "./chassis";
import { buildHubMotor } from "./hub-motor";
import { cableBody, cableLight, energyUniforms, glass, PALETTE, type PathPalette } from "./materials";

/*
 * Rear end of the kart, seen from the right behind: battery pack in its box, and a power line from each connector on
 * the box to the hub motor on that side. The main contactors show as the piece of each line next to the box, which is
 * only there while they are closed. The right side is built once and mirrored to the left, which also makes the wheels
 * turn the way they do on the kart. For coordinates and scale see chassis.ts.
 */

export interface SceneInput extends PathInput {
    current: number | null;
    /** drive.reverse */
    reverse: number | null;
}

/** Middle of the right motor on the axle. */
const MOTOR_X = 2.6;
const MOTOR_SCALE = new THREE.Vector3(0.8, 0.8, 1.15);

/** Viewing direction: from behind (0) towards the kart's right, and down on it. */
const YAW = 0.38;
const PITCH = 0.44;
/** What the camera looks at: the middle of the canvas. */
const TARGET = new THREE.Vector3(0.12, -0.08, -0.7);

/** Lit distance at which the light has reached the motor. */
const REVEAL_MOTOR = 1.9;
const REVEAL_FULL = 3;
/** Units per second the light runs into the motors after the contactors close. */
const REVEAL_SPEED = 5;

const FOV = 11;

/** Moves `from` towards `to`, about 95 % of the way after 3 `tau` seconds, and lands exactly on it. */
const ease = (from: number, to: number, dt: number, tau: number) => {
    const next = to + (from - to) * Math.exp(-dt / tau);
    return Math.abs(next - to) < 0.002 ? to : next;
};

/** Sets uv.x to the distance from the battery, for the light in the cable. */
function measure(geometry: THREE.BufferGeometry, length: number): THREE.BufferGeometry {
    const uv = geometry.getAttribute("uv");
    for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * length);
    return geometry;
}

export class PowerPath {
    readonly scene = new THREE.Scene();
    readonly camera = new THREE.PerspectiveCamera(FOV, 1, 1, 100);

    private readonly palette: PathPalette;
    private readonly energy = energyUniforms();
    /** Glow of the pack: it lights up before the motors do. */
    private readonly packGlow = { value: 0 };
    private readonly arrows: THREE.Object3D[] = [];
    private readonly rotors: { left: THREE.Object3D; right: THREE.Object3D };
    private readonly driveColor: THREE.Color;
    private readonly regenColor: THREE.Color;
    private readonly driveHot: THREE.Color;
    private readonly regenHot: THREE.Color;

    private input: SceneInput = { contactors: null, flow: null, current: null, rpmLeft: null, rpmRight: null, reverse: null };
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
        const packEnergy = { ...this.energy, uMotor: this.packGlow };
        const pack = buildBatteryPack(this.palette, packEnergy, { x: CONNECTOR.x, z: PANEL_Z - BOX_FLOOR.z });
        const battery = new THREE.Group().add(pack);
        battery.position.copy(BOX_FLOOR);
        this.scene.add(battery, buildBatteryBox(this.palette, packEnergy), left.side, right.side);
    }

    /** Fits STAGE into a canvas of this shape. */
    resize(aspect: number): void {
        this.camera.aspect = aspect;
        const distance = Math.max(STAGE.h, STAGE.w / aspect) / 2 / Math.tan((FOV * Math.PI) / 360);
        this.camera.position.setFromSphericalCoords(distance, Math.PI / 2 - PITCH, YAW).add(TARGET);
        this.camera.lookAt(TARGET);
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

        // The line to the battery fades in, and then the light runs on to the motors. Opening fades both together.
        e.uLink.value = to(e.uLink.value, closed ? 1 : 0, closed ? 0.12 : 0.15);
        if (closed && e.uLink.value > 0.9) e.uReveal.value = this.reducedMotion ? REVEAL_FULL : Math.min(REVEAL_FULL, e.uReveal.value + REVEAL_SPEED * t);
        else if (e.uLink.value === 0) e.uReveal.value = 0;
        if (closed && e.uReveal.value < REVEAL_FULL) moving = true;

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
        const glow = flowing ? 0.5 + 0.5 * strength : closed ? 0.42 : 0;
        this.packGlow.value = to(this.packGlow.value, glow, 0.2);
        e.uMotor.value = to(e.uMotor.value, e.uReveal.value > REVEAL_MOTOR ? glow : 0, 0.2);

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
        return moving;
    }

    dispose(): void {
        this.scene.traverse((o) => {
            if (!(o instanceof THREE.Mesh || o instanceof THREE.LineSegments)) return;
            o.geometry.dispose();
            (o.material as THREE.Material).dispose();
            if (o instanceof THREE.InstancedMesh) o.dispose();
        });
    }

    /** The right side: frame, power line and motor. */
    private buildSide(): { side: THREE.Group; rotor: THREE.Object3D } {
        const side = new THREE.Group();
        const { palette, energy } = this;
        const core = cableLight(palette, energy);
        const halo = cableLight(palette, energy, true);
        const tube = glass(palette, energy, { face: 0.06, rim: 0.6, tint: 0.3, cable: true });

        const { x, y, depth } = CONNECTOR;
        const start = PANEL_Z + depth;
        const curve = new THREE.CatmullRomCurve3(
            [
                [x, y, start],
                [x + 0.12, y, start + 0.3],
                [x + 0.6, y - 0.04, start + 0.42],
                [1.6, 0.24, 0.3],
                [2.1, 0.02, 0.04],
                [MOTOR_X, 0, 0],
            ].map((p) => new THREE.Vector3(...p)),
            false,
            "centripetal"
        );
        const length = curve.getLength();
        /** A tube along the power line. */
        const tubeMesh = (radius: number, material: THREE.Material, order: number) => {
            const mesh = new THREE.Mesh(measure(new THREE.TubeGeometry(curve, 64, radius, 12), length), material);
            mesh.renderOrder = order;
            return mesh;
        };
        side.add(tubeMesh(0.09, cableBody(palette, energy), -3), tubeMesh(0.24, halo, -2), tubeMesh(0.05, core, -1), tubeMesh(0.09, tube, 0));

        // Reduced motion: a still arrow instead of running pulses.
        const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.26, 20), new THREE.MeshBasicMaterial({ color: palette.glass }));
        arrow.position.set(1.2, y + 0.05, 0.55);
        arrow.visible = false;
        this.arrows.push(arrow);
        side.add(arrow);

        const { group, rotor } = buildHubMotor(palette, energy);
        group.position.x = MOTOR_X;
        group.rotation.y = Math.PI / 2;
        group.scale.copy(MOTOR_SCALE);
        const axle = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, ARM_X - MOTOR_X, 12).rotateZ(Math.PI / 2), glass(palette, energy, { face: 0.15, rim: 0.4, tint: 0.2 }));
        axle.position.x = (MOTOR_X + ARM_X) / 2;
        side.add(group, axle, buildFrameSide(palette, energyUniforms()));
        return { side, rotor };
    }
}
