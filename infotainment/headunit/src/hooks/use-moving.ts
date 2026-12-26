import { useSignals } from "@/stores/signals";

/** From this speed (km/h) dialogs make room for the Drive page; same limit as main's standstill.ts. */
const MOVING_KMH = 0.5;

export const useMoving = (): boolean =>
    useSignals(({ "drive.speed": speed }) => !!speed && !speed.stale && Math.abs(speed.value) >= MOVING_KMH);
