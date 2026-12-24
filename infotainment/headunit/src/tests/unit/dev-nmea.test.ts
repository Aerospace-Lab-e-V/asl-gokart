import { acknowledge, nmeaEpoch, nmeaLine } from "@/main/dev/nmea";

const AT = new Date("2026-12-24T10:20:30.400Z");
const fix = { lat: 48.5941, lon: 8.866, speed: 18.52, heading: 90, altitude: 432, hdop: 0.9 };

test("checksum as in the NMEA standard", () => {
    expect(nmeaLine("GPGLL,5057.970,N,00146.110,E,142451,A")).toBe("$GPGLL,5057.970,N,00146.110,E,142451,A*27\r\n");
});

test("an epoch with a fix", () => {
    const [rmc, gga, gsa] = nmeaEpoch({ satellites: 9, fix }, AT).split("\r\n");
    expect(rmc).toMatch(/^\$GPRMC,102030\.40,A,4835\.64600,N,00851\.96000,E,10\.000,90\.00,241226,,,A\*/);
    expect(gga).toMatch(/^\$GPGGA,102030\.40,4835\.64600,N,00851\.96000,E,1,09,0\.90,432\.0,M,47\.0,M,,\*/);
    expect(gsa).toMatch(/^\$GPGSA,A,3,01,02,03,04,05,06,07,08,09,,,,0\.90,0\.90,0\.90\*/);
});

test("minutes never round up to 60", () => {
    expect(nmeaEpoch({ satellites: 9, fix: { ...fix, lat: 48.99999999999 } }, AT)).toContain(",4900.00000,N,");
});

test("searching: no position", () => {
    const [rmc, gga] = nmeaEpoch({ satellites: 4, fix: null }, AT).split("\r\n");
    expect(rmc).toMatch(/^\$GPRMC,102030\.40,V,,,,,,,241226,,,N\*/);
    expect(gga).toMatch(/^\$GPGGA,102030\.40,,,,,0,04,99\.99,,,,,,\*/);
});

test("acknowledges configuration messages, also when they arrive in pieces", () => {
    // CFG-RATE from ubx.rs, 5 Hz.
    const rate = Buffer.from([0xb5, 0x62, 0x06, 0x08, 0x06, 0x00, 0xc8, 0x00, 0x01, 0x00, 0x01, 0x00, 0xde, 0x6a]);
    const first = acknowledge(Buffer.concat([rate, rate.subarray(0, 9)]));
    const ack = Buffer.from([0xb5, 0x62, 0x05, 0x01, 0x02, 0x00, 0x06, 0x08, 0x16, 0x3f]);
    expect(first.acks).toEqual(ack);
    const second = acknowledge(Buffer.concat([first.rest, rate.subarray(9)]));
    expect(second.acks).toEqual(ack);
    expect(second.rest).toHaveLength(0);
});
