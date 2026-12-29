import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { coil, glass, ringGlow, type EnergyUniforms, type PathPalette } from "./materials";

const MOTOR_RADIUS = 1.3;
/** Tyre around the motor; the wheel is 45 cm across. */
const TYRE = { inner: 1.33, outer: 1.75, half: 0.42, shoulder: 0.16 };

const COILS = 12;
const MAGNETS = 24;
const BOLTS = 12;
const COIL_RADIUS = 0.83;

/** `count` copies on a circle around the axle, each turned to face outwards. */
function around(geometry: THREE.BufferGeometry, material: THREE.Material, count: number, radius: number, z = 0): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geometry, material, count);
    const m = new THREE.Matrix4();
    for (let i = 0; i < count; i++) {
        const a = ((i + 0.5) / count) * Math.PI * 2;
        m.makeRotationZ(a - Math.PI / 2).setPosition(Math.cos(a) * radius, Math.sin(a) * radius, z);
        mesh.setMatrixAt(i, m);
    }
    return mesh;
}

const wire = (radius: number, material: THREE.Material, z = 0, thickness = 0.008) => {
    const mesh = new THREE.Mesh(new THREE.TorusGeometry(radius, thickness, 6, 96), material);
    mesh.position.z = z;
    return mesh;
};

/** Open tube around the axle. */
const shell = (radius: number, depth: number, material: THREE.Material) => {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, depth, 72, 1, true), material);
    mesh.rotation.x = Math.PI / 2;
    return mesh;
};

/** Slick tyre, a glass ring with rounded shoulders. */
function tyre(palette: PathPalette, energy: EnergyUniforms): THREE.Object3D[] {
    const { inner, outer, half, shoulder } = TYRE;
    const corner = (z: number, from: number) =>
        Array.from({ length: 7 }, (_, i) => {
            const a = from + (i / 6) * (Math.PI / 2);
            return new THREE.Vector2(outer - shoulder + Math.cos(a) * shoulder, z + Math.sin(a) * shoulder);
        });
    const profile = [new THREE.Vector2(inner, -half), ...corner(-half + shoulder, -Math.PI / 2), ...corner(half - shoulder, 0), new THREE.Vector2(inner, half)];
    // Turned about y and tipped onto the axle, the faces would point inwards.
    profile.reverse();
    const rubber = glass(palette, energy, { face: 0.05, rim: 0.4, tint: 0.12, shine: 0.1 });
    const groove = glass(palette, energy, { face: 0.12, rim: 0.12, tint: 0.12 });
    const body = new THREE.Mesh(new THREE.LatheGeometry(profile, 72).rotateX(Math.PI / 2), rubber);
    return [body, ...[-0.18, 0, 0.18].map((z) => wire(outer, groove, z))];
}

/**
 * Hub motor in its tyre, in clear glass, axle along z. As in the real one the outer ring with its magnets and bolts turns
 * (`rotor`), while the coils stand still.
 */
export function buildHubMotor(palette: PathPalette, energy: EnergyUniforms): { group: THREE.Group; rotor: THREE.Group } {
    const group = new THREE.Group();
    const clear = glass(palette, energy, { face: 0.05, rim: 0.55, tint: 0.35, shine: 0.06 });
    clear.side = THREE.DoubleSide;
    const line = glass(palette, energy, { face: 0.45, rim: 0.3, tint: 0.75 });
    const fine = glass(palette, energy, { face: 0.2, rim: 0.2, tint: 0.75 });

    const rotor = new THREE.Group();
    const rim = new THREE.Mesh(new THREE.RingGeometry(1.17, MOTOR_RADIUS, 96), clear);
    rim.position.z = 0.24;
    rotor.add(
        shell(MOTOR_RADIUS, 0.48, clear),
        shell(1.17, 0.48, clear),
        rim,
        wire(MOTOR_RADIUS, line, 0.24, 0.012),
        wire(MOTOR_RADIUS, fine, -0.24),
        wire(1.17, line, 0.24),
        wire(1.03, fine, 0.2),
        around(new RoundedBoxGeometry(0.2, 0.09, 0.38, 2, 0.025), glass(palette, energy, { face: 0.13, rim: 0.4, tint: 0.5, shine: 0.08 }), MAGNETS, 1.1),
        around(new THREE.SphereGeometry(0.034, 10, 8), line, BOLTS, 1.235, 0.25)
    );

    const coilGeometry = new RoundedBoxGeometry(0.33, 0.25, 0.36, 3, 0.09);
    coilGeometry.setAttribute(
        "aPhase",
        new THREE.InstancedBufferAttribute(Float32Array.from({ length: COILS }, (_, i) => (i % 3) * ((Math.PI * 2) / 3)), 1)
    );
    const glow = new THREE.Mesh(new THREE.CircleGeometry(MOTOR_RADIUS, 64), ringGlow(palette, energy, COIL_RADIUS, 0.2));
    glow.position.z = -0.1;
    const hub = new THREE.Mesh(new THREE.RingGeometry(0.13, 0.36, 48), clear);
    hub.position.z = 0.2;
    group.add(
        ...tyre(palette, energy),
        glow,
        around(coilGeometry, coil(palette, energy), COILS, COIL_RADIUS),
        around(new RoundedBoxGeometry(0.1, 0.27, 0.16, 2, 0.03), clear, COILS, 0.52),
        shell(0.67, 0.3, clear),
        shell(0.36, 0.4, clear),
        hub,
        wire(0.67, line, 0.15),
        wire(0.63, fine, 0.15),
        wire(0.36, line, 0.2),
        wire(0.25, fine, 0.2),
        wire(0.13, line, 0.2, 0.012),
        rotor
    );
    return { group, rotor };
}
