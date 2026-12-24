/* What a u-blox 6 sends for one navigation solution, as kart-agent reads it (crates/kart-agent/src/gps). */

export interface GpsEpoch {
    satellites: number;
    /** Null while the receiver searches. */
    fix: {
        lat: number;
        lon: number;
        /** km/h over ground. */
        speed: number;
        /** Degrees; null at low speed. */
        heading: number | null;
        altitude: number;
        hdop: number;
    } | null;
}

const KMH_PER_KNOT = 1.852;

export function nmeaLine(body: string): string {
    let sum = 0;
    for (const c of body) sum ^= c.charCodeAt(0);
    return `$${body}*${sum.toString(16).toUpperCase().padStart(2, "0")}\r\n`;
}

/** `4835.64600,N`: degrees and minutes in one number. */
function coordinate(degrees: number, digits: number, [positive, negative]: string): string {
    // In 1e-5 minutes, so that rounding never yields 60 minutes.
    const total = Math.round(Math.abs(degrees) * 60e5);
    const minutes = ((total % 60e5) / 1e5).toFixed(5).padStart(8, "0");
    return `${String(Math.floor(total / 60e5)).padStart(digits, "0")}${minutes},${degrees < 0 ? negative : positive}`;
}

/** RMC, GGA and GSA; GSA ends the epoch. */
export function nmeaEpoch({ satellites, fix }: GpsEpoch, at: Date): string {
    const iso = at.toISOString();
    const time = `${iso.slice(11, 19).replaceAll(":", "")}.${iso.slice(20, 22)}`;
    const date = iso.slice(8, 10) + iso.slice(5, 7) + iso.slice(2, 4);
    const position = fix ? `${coordinate(fix.lat, 2, "NS")},${coordinate(fix.lon, 3, "EW")}` : ",,,";
    const speed = fix ? (fix.speed / KMH_PER_KNOT).toFixed(3) : "";
    const course = fix?.heading?.toFixed(2) ?? "";
    const hdop = (fix?.hdop ?? 99.99).toFixed(2);
    const used = Array.from({ length: 12 }, (_, i) => (fix && i < satellites ? String(i + 1).padStart(2, "0") : ""));
    return [
        `GPRMC,${time},${fix ? "A" : "V"},${position},${speed},${course},${date},,,${fix ? "A" : "N"}`,
        `GPGGA,${time},${position},${fix ? 1 : 0},${String(satellites).padStart(2, "0")},${hdop},${fix ? `${fix.altitude.toFixed(1)},M,47.0,M` : ",,,"},,`,
        `GPGSA,A,${fix ? 3 : 1},${used.join()},${hdop},${hdop},${hdop}`,
    ]
        .map(nmeaLine)
        .join("");
}

const UBX_HEADER = 6;
const CLASS_CFG = 0x06;

function ubxFrame(cls: number, id: number, payload: number[]): Buffer {
    const body = [cls, id, payload.length & 0xff, payload.length >> 8, ...payload];
    let a = 0;
    let b = 0;
    for (const x of body) {
        a = (a + x) & 0xff;
        b = (b + a) & 0xff;
    }
    return Buffer.from([0xb5, 0x62, ...body, a, b]);
}

/** Accepts every configuration message in `input`. `rest` is an unfinished message to prepend to the next bytes. */
export function acknowledge(input: Buffer): { acks: Buffer; rest: Buffer } {
    const acks: Buffer[] = [];
    let rest = input;
    for (;;) {
        const start = rest.indexOf(Buffer.from([0xb5, 0x62]));
        if (start < 0) return { acks: Buffer.concat(acks), rest: rest.subarray(Math.max(0, rest.length - 1)) };
        rest = rest.subarray(start);
        const length = rest.length < UBX_HEADER ? Infinity : UBX_HEADER + rest.readUInt16LE(4) + 2;
        if (rest.length < length) return { acks: Buffer.concat(acks), rest };
        if (rest[2] === CLASS_CFG) acks.push(ubxFrame(0x05, 0x01, [rest[2], rest[3]]));
        rest = rest.subarray(length);
    }
}
