import * as THREE from "three";

/*
 * Shaders of the power path. The glass and the glow are drawn in the fragment shader from the viewing angle, so
 * there is no transmission pass, no bloom pass and no light: the Pi 4 has little fill rate to spare.
 */

export interface PathPalette {
    /** Glass edges and everything without energy. */
    glass: string;
    drive: string;
    regen: string;
    /** Head of a pulse. */
    hot: { drive: string; regen: string };
    warn: string;
    low: string;
    /** Glow adds light on dark; on white it can only cover, so it is blended normally there. */
    blending: THREE.Blending;
    /** Alpha of the glass; dark lines on white need more. */
    glassAlpha: number;
}

export const PALETTE: Record<"dark" | "light", PathPalette> = {
    dark: {
        glass: "#a9bbd4",
        drive: "#00adef",
        regen: "#22c55e",
        hot: { drive: "#e6f8ff", regen: "#e9ffef" },
        warn: "#f59e0b",
        low: "#ef4444",
        blending: THREE.AdditiveBlending,
        glassAlpha: 1,
    },
    light: {
        glass: "#475569",
        drive: "#0296d6",
        regen: "#16a34a",
        hot: { drive: "#075985", regen: "#14532d" },
        warn: "#d97706",
        low: "#dc2626",
        blending: THREE.NormalBlending,
        glassAlpha: 1.15,
    },
};

/** Distance between two pulses, in scene units. */
export const PULSE_SPACING = 0.95;

/** Energy on one side of the path, shared by all its materials; written every frame. */
export interface EnergyUniforms {
    uEnergy: { value: THREE.Color };
    uHot: { value: THREE.Color };
    /** Steady glow, 0-1. */
    uGlow: { value: number };
    /** Strength of the pulses, 0-1. */
    uPulse: { value: number };
    /** How far the pulses have travelled, in scene units. */
    uPhase: { value: number };
    /** 1: battery to motor, -1: motor to battery. */
    uDir: { value: number };
    /** The path is lit up to this distance from the battery. */
    uReveal: { value: number };
    /** Angle of the stator field, rad. */
    uField: { value: number };
    /** Glow of the motor, 0-1. */
    uMotor: { value: number };
}

export const energyUniforms = (): EnergyUniforms => ({
    uEnergy: { value: new THREE.Color() },
    uHot: { value: new THREE.Color() },
    uGlow: { value: 0 },
    uPulse: { value: 0 },
    uPhase: { value: 0 },
    uDir: { value: 1 },
    uReveal: { value: 0 },
    uField: { value: 0 },
    uMotor: { value: 0 },
});

const VERTEX = /* glsl */ `
    attribute float aPhase;
    varying vec3 vNormal;
    varying vec3 vView;
    varying vec3 vLocal;
    varying float vAlong;
    varying float vPhase;
    void main() {
        vec4 p = vec4(position, 1.0);
        vec3 n = normal;
        #ifdef USE_INSTANCING
            p = instanceMatrix * p;
            n = mat3(instanceMatrix) * n;
        #endif
        vec4 mv = modelViewMatrix * p;
        vNormal = normalize(normalMatrix * n);
        vView = normalize(-mv.xyz);
        vLocal = position;
        vAlong = uv.x;
        vPhase = aPhase;
        gl_Position = projectionMatrix * mv;
    }
`;

const HEAD = /* glsl */ `
    varying vec3 vNormal;
    varying vec3 vView;
    varying vec3 vLocal;
    varying float vAlong;
    varying float vPhase;
`;

const base = (uniforms: object, fragmentShader: string, extra: THREE.ShaderMaterialParameters = {}) =>
    new THREE.ShaderMaterial({
        uniforms: uniforms as Record<string, THREE.IUniform>,
        vertexShader: VERTEX,
        fragmentShader: HEAD + fragmentShader,
        transparent: true,
        depthWrite: false,
        ...extra,
    });

/** Clear glass: faint face, bright edges, one highlight. Takes on the energy's colour as the motor glows. */
export const glass = (p: PathPalette, e: EnergyUniforms, { face = 0.05, rim = 0.6, tint = 0.6 } = {}) =>
    base(
        {
            uEnergy: e.uEnergy,
            uMotor: e.uMotor,
            uGlass: { value: new THREE.Color(p.glass) },
            uFace: { value: face * p.glassAlpha },
            uRim: { value: rim * p.glassAlpha },
            uTint: { value: tint },
        },
        /* glsl */ `
            uniform vec3 uEnergy, uGlass;
            uniform float uMotor, uFace, uRim, uTint;
            void main() {
                vec3 n = normalize(vNormal);
                vec3 v = normalize(vView);
                float edge = pow(1.0 - abs(dot(n, v)), 2.5);
                float shine = pow(max(dot(reflect(-normalize(vec3(-0.4, 0.8, 0.9)), n), v), 0.0), 36.0);
                vec3 color = mix(uGlass, uEnergy, uTint * uMotor);
                float alpha = uFace + uRim * edge + 0.45 * shine;
                gl_FragColor = vec4(mix(color, vec3(1.0), 0.6 * shine), alpha);
                #include <colorspace_fragment>
            }
        `
    );

/** The light inside a cable. uv.x is the distance from the battery. `halo` draws the soft light around it instead. */
export const cableLight = (p: PathPalette, e: EnergyUniforms, halo = false) =>
    base(
        { ...e, uHalo: { value: halo ? 1 : 0 }, uGlass: { value: new THREE.Color(p.glass) } },
        /* glsl */ `
            uniform vec3 uEnergy, uHot, uGlass;
            uniform float uGlow, uPulse, uPhase, uDir, uReveal, uHalo;
            void main() {
                float facing = abs(dot(normalize(vNormal), normalize(vView)));
                float lit = 1.0 - smoothstep(uReveal - 0.2, uReveal, vAlong);
                float f = fract((vAlong * uDir - uPhase) / ${PULSE_SPACING.toFixed(2)});
                // The halo's head is softer, or its light would end in a straight edge across the cable.
                float comet = pow(f, 3.5) * (1.0 - smoothstep(mix(0.94, 0.72, uHalo), 1.0, f)) * uPulse * (1.0 + uHalo);
                float light = lit * (uGlow + comet);
                vec3 color = mix(uEnergy, uHot, clamp(comet * 1.1 - 0.25, 0.0, 0.85) * (1.0 - uHalo));
                float alpha = mix(min(light, 1.0), 0.42 * light * facing * facing * facing, uHalo);
                float unlit = (1.0 - lit) * 0.12 * (1.0 - uHalo);
                gl_FragColor = vec4(mix(color, uGlass, unlit / max(alpha + unlit, 0.001)), alpha + unlit);
                #include <colorspace_fragment>
            }
        `,
        { blending: halo ? p.blending : THREE.NormalBlending }
    );

/** Stator coils: windings that light up phase by phase with the field (instances carry their phase in aPhase). */
export const coil = (p: PathPalette, e: EnergyUniforms) =>
    base(
        { ...e, uGlass: { value: new THREE.Color(p.glass) } },
        /* glsl */ `
            uniform vec3 uEnergy, uHot, uGlass;
            uniform float uField, uPulse, uMotor;
            void main() {
                float edge = pow(1.0 - abs(dot(normalize(vNormal), normalize(vView))), 1.5);
                float winding = 0.55 + 0.45 * sin(vLocal.x * 95.0);
                float phase = 0.5 + 0.5 * cos(vPhase - uField);
                float light = uMotor * (0.5 + uPulse * (1.5 * phase * phase - 0.35));
                vec3 color = mix(uGlass, mix(uEnergy, uHot, clamp(light - 0.7, 0.0, 0.7)), min(1.0, uMotor * 1.6));
                gl_FragColor = vec4(color, (0.16 + 0.8 * light) * winding + 0.35 * edge);
                #include <colorspace_fragment>
            }
        `
    );

/** Soft ring of light behind the coils; the plane's uv runs over the whole disc. */
export const ringGlow = (p: PathPalette, e: EnergyUniforms, radius: number, width: number) =>
    base(
        { uEnergy: e.uEnergy, uMotor: e.uMotor, uPulse: e.uPulse, uRadius: { value: radius }, uWidth: { value: width } },
        /* glsl */ `
            uniform vec3 uEnergy;
            uniform float uMotor, uPulse, uRadius, uWidth;
            void main() {
                float d = (length(vLocal.xy) - uRadius) / uWidth;
                gl_FragColor = vec4(uEnergy, exp(-d * d) * uMotor * (0.22 + 0.3 * uPulse));
                #include <colorspace_fragment>
            }
        `,
        { blending: p.blending }
    );

/** Battery charge: brighter towards its surface, with the cell layers as fine lines. */
export const charge = () =>
    base(
        { uColor: { value: new THREE.Color() }, uLevel: { value: 0 }, uHeight: { value: 1 } },
        /* glsl */ `
            uniform vec3 uColor;
            uniform float uLevel, uHeight;
            void main() {
                float y = vLocal.y / uHeight + 0.5;
                if (y > uLevel) discard;
                float edge = pow(1.0 - abs(dot(normalize(vNormal), normalize(vView))), 2.0);
                float cell = smoothstep(0.42, 0.5, abs(fract(y * 8.0) - 0.5));
                float surface = smoothstep(0.03, 0.0, uLevel - y);
                gl_FragColor = vec4(uColor, (0.2 + 0.22 * y / max(uLevel, 0.01) + 0.25 * edge) * (1.0 - 0.6 * cell) + 0.5 * surface);
                #include <colorspace_fragment>
            }
        `
    );
