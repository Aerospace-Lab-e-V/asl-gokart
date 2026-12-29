import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { glass, type EnergyUniforms, type PathPalette } from "./materials";

/*
 * The parts of the kart around the power path, with the proportions of the CAD model (1 unit is 16 cm). Kart
 * coordinates: x to the right, y up, z to the rear. The origin is in the middle of the rear axle.
 */

/** Rear panel of the battery box, and the connector of the right motor's line on it. */
export const PANEL_Z = -0.1;
export const CONNECTOR = { x: 0.45, y: 0.42, size: 0.24, depth: 0.2 };

/** Battery box. The rear corners are notched around the frame. */
const BOX = { half: 1.3, panelHalf: 1.08, notch: 0.24, length: 2.45, top: 0.8, bottom: -0.68 };
/** Middle of the box floor, where the pack stands. */
export const BOX_FLOOR = new THREE.Vector3(0, BOX.bottom, PANEL_Z - BOX.notch - (BOX.length - BOX.notch) / 2);

/** The frame is made of two square tubes on top of each other, drawn as one. */
const TUBE = 0.17;
/** Right half of the frame, from the rear crossbar forwards, and the arm that holds the outer end of the axle. */
const CROSSBAR_Z = 0.12;
const SIDE_BAR: [x: number, z: number][] = [[0, CROSSBAR_Z], [1.5, CROSSBAR_Z], [1.5, -1.25], [1.85, -1.65], [1.85, -2.55]];
const ARM: [x: number, z: number][] = [[1.85, -1.65], [3.75, -1.2], [3.75, 0.2]];
export const ARM_X = 3.75;

/** The outline of a body as fine lines, as in a technical drawing. */
const outline = (geometry: THREE.BufferGeometry, material: THREE.Material) => new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 30), material);

const lines = (palette: PathPalette, opacity: number) =>
    new THREE.LineBasicMaterial({ color: palette.glass, transparent: true, opacity: Math.min(1, opacity * palette.glassAlpha), depthWrite: false });

/** The battery box with its connectors, in glass. */
export function buildBatteryBox(palette: PathPalette, energy: EnergyUniforms): THREE.Group {
    const group = new THREE.Group();
    const front = PANEL_Z - BOX.length;
    const inner = PANEL_Z - BOX.notch;
    // Seen from above; the shape's y is the kart's -z.
    const shape = new THREE.Shape(
        (
            [
                [-BOX.half, front], [BOX.half, front], [BOX.half, inner], [BOX.panelHalf, inner],
                [BOX.panelHalf, PANEL_Z], [-BOX.panelHalf, PANEL_Z], [-BOX.panelHalf, inner], [-BOX.half, inner],
            ] as const
        ).map(([x, z]) => new THREE.Vector2(x, -z))
    );
    const housing = new THREE.ExtrudeGeometry(shape, { depth: BOX.top - BOX.bottom, bevelEnabled: false }).rotateX(-Math.PI / 2).translate(0, BOX.bottom, 0);
    group.add(new THREE.Mesh(housing, glass(palette, energy, { face: 0.04, rim: 0.12, tint: 0.4 })), outline(housing, lines(palette, 0.6)));

    const fitting = glass(palette, energy, { face: 0.3, rim: 0.6, tint: 0.6 });
    for (const side of [-1, 1]) {
        const { x, y, size, depth } = CONNECTOR;
        const flange = new THREE.Mesh(new THREE.BoxGeometry(size * 1.5, size * 1.5, 0.03), fitting);
        flange.position.set(side * x, y, PANEL_Z);
        const plug = new THREE.Mesh(new RoundedBoxGeometry(size, size, depth, 3, 0.05), fitting);
        plug.position.set(side * x, y, PANEL_Z + depth / 2);
        group.add(flange, plug);
    }
    return group;
}

/** The frame tubes along a bent line, mitred at the bends. */
function tubes(path: [x: number, z: number][]): THREE.BufferGeometry {
    const points = path.map(([x, z]) => new THREE.Vector2(x, -z));
    const offset = (side: number) =>
        points.map((p, i) => {
            const before = i > 0 ? p.clone().sub(points[i - 1]).normalize() : null;
            const after = i < points.length - 1 ? points[i + 1].clone().sub(p).normalize() : null;
            const along = (before ?? after!).clone().add(after ?? before!).normalize();
            const normal = new THREE.Vector2(-along.y, along.x);
            const reach = TUBE / 2 / Math.abs(normal.dot(new THREE.Vector2(-(before ?? after!).y, (before ?? after!).x)));
            return p.clone().addScaledVector(normal, side * reach);
        });
    const shape = new THREE.Shape([...offset(1), ...offset(-1).reverse()]);
    return new THREE.ExtrudeGeometry(shape, { depth: 2 * TUBE, bevelEnabled: false }).rotateX(-Math.PI / 2).translate(0, -TUBE, 0);
}

/** Right half of the rear frame, to be mirrored for the left. It carries no energy and keeps its own colour. */
export function buildFrameSide(palette: PathPalette, still: EnergyUniforms): THREE.Group {
    const group = new THREE.Group();
    const face = glass(palette, still, { face: 0.07, rim: 0.1 });
    const edge = lines(palette, 0.28);
    for (const path of [SIDE_BAR, ARM]) {
        const geometry = tubes(path);
        group.add(new THREE.Mesh(geometry, face), outline(geometry, edge));
    }
    return group;
}
