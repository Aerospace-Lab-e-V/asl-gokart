import * as THREE from "three";
import { cell, glass, type EnergyUniforms, type PathPalette } from "./materials";

/*
 * The kart's 16S16P pack: 256 18650 cells in two grids of 8 x 16. Each column of 16 cells is one parallel group.
 * Cells stand along z in here, which the group turns up.
 */

const GRIDS = 2;
const COLUMNS = 8;
const ROWS = 16;
const PITCH = 0.122;
const CELL_RADIUS = 0.055;
/** True to scale: an 18650 is 18 mm wide and 65 mm long. */
const CELL_LENGTH = CELL_RADIUS * 2 * (65 / 18);
const GRID_GAP = 0.08;
const CELLS_H = ROWS * PITCH;

const columnX = (column: number) =>
    (column - (GRIDS * COLUMNS - 1) / 2) * PITCH + (column < COLUMNS ? -GRID_GAP / 2 : GRID_GAP / 2);
const rowY = (row: number) => (row - (ROWS - 1) / 2) * PITCH;

function instances(geometry: THREE.BufferGeometry, material: THREE.Material, at: [x: number, y: number, z: number][]): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geometry, material, at.length);
    const m = new THREE.Matrix4();
    at.forEach((position, i) => mesh.setMatrixAt(i, m.makeTranslation(...position)));
    return mesh;
}

/**
 * The pack, standing on the origin. The pulses gather at `outlet`, seen from the middle of the pack: where the line
 * of the right motor leaves the box, mirrored for the left. `energy.uMotor` is the glow of the pack here.
 */
export function buildBatteryPack(palette: PathPalette, energy: EnergyUniforms, outlet: { x: number; z: number }): THREE.Group {
    const group = new THREE.Group();
    group.rotation.x = -Math.PI / 2;
    group.position.y = CELL_LENGTH / 2;

    // Nearest cell first, seen from the right behind: they write depth, so each pixel is only shaded for the cell in front.
    const cells: [number, number, number][] = [];
    for (let row = 0; row < ROWS; row++) for (let column = GRIDS * COLUMNS - 1; column >= 0; column--) cells.push([columnX(column), rowY(row), 0]);
    const cellGeometry = new THREE.CylinderGeometry(CELL_RADIUS, CELL_RADIUS, CELL_LENGTH, 14).rotateX(Math.PI / 2);
    // Distance to the outlet of this side, counted like in the cable that starts there.
    const distance = ([x, y]: [number, number, number]) => -Math.hypot(Math.abs(x) - outlet.x, -y - outlet.z);
    cellGeometry.setAttribute("aPhase", new THREE.InstancedBufferAttribute(Float32Array.from(cells, distance), 1));
    const cellMesh = instances(cellGeometry, cell(palette, energy, CELL_RADIUS, CELL_LENGTH), cells);
    cellMesh.renderOrder = -4;

    // Nickel strips: along each parallel group, with links to the group it is in series with on this side.
    const nickel = glass(palette, energy, { face: 0.6, rim: 0.3, tint: 0.3 });
    const top = CELL_LENGTH / 2 + 0.006;
    const strips = instances(
        new THREE.BoxGeometry(0.03, CELLS_H - PITCH * 0.4, 0.006),
        nickel,
        Array.from({ length: GRIDS * COLUMNS }, (_, column) => [columnX(column), 0, top])
    );
    const links: [number, number, number][] = [];
    for (let column = 0; column < GRIDS * COLUMNS; column += 2)
        for (let row = 0; row < ROWS; row++) links.push([columnX(column) + PITCH / 2, rowY(row), top]);

    group.add(
        cellMesh,
        strips,
        instances(new THREE.BoxGeometry(PITCH - 0.03, 0.03, 0.006), nickel, links)
    );
    return group;
}
