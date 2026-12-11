#pragma once
/// @file motor_link.hpp
/// The reverse gear as zc_lights learns it from the zc_motor telemetry.
/// Hardware-independent so the timing can be unit tested (pio test -e native).
///
/// - Reverse on: at once, on the first sample that reports it.
/// - Reverse off: once the samples have said "not reverse" for REVERSE_OFF_DELAY_MS
///   without a break, so one bad sample does not blink the lights.
/// - No sample for TIMEOUT_MS: the state is forgotten and reverse counts as off.
///
/// Times are millis() values. Elapsed time is computed signed, so a sample stamped
/// a little after the caller read its `now` (it arrives inside rt.process(now))
/// counts as 0 ms old, not as 49 days old.

#include <cstdint>

struct MotorLinkTiming {
    /// zc_motor notifies every 100 ms.
    static constexpr uint32_t TIMEOUT_MS           = 1000;
    /// Off after three "not reverse" samples in a row (0, 100, 200 ms).
    static constexpr uint32_t REVERSE_OFF_DELAY_MS = 200;
};

/// Milliseconds from `since` to `now`; 0 when `since` is later than `now`.
constexpr uint32_t elapsed_ms(uint32_t now, uint32_t since) {
    const int32_t d = static_cast<int32_t>(now - since);
    return d > 0 ? static_cast<uint32_t>(d) : 0;
}

class MotorLink {
public:
    /// One telemetry sample. True when the reverse gear changed; read it with reverse().
    bool on_sample(bool reverse, uint32_t now) {
        last_sample_ms_ = now;
        known_          = true;

        if (reverse) {
            off_pending_ = false;
            if (reverse_) return false;
            reverse_ = true;
            return true;
        }

        if (!reverse_) return false;
        if (!off_pending_) {
            off_pending_  = true;
            off_since_ms_ = now;
        }
        if (elapsed_ms(now, off_since_ms_) < MotorLinkTiming::REVERSE_OFF_DELAY_MS) return false;
        reverse_     = false;
        off_pending_ = false;
        return true;
    }

    /// Call every loop. True once when zc_motor has been silent for TIMEOUT_MS;
    /// the state is then forgotten (reverse off, not known).
    bool check_timeout(uint32_t now) {
        if (!known_ || elapsed_ms(now, last_sample_ms_) < MotorLinkTiming::TIMEOUT_MS) return false;
        forget();
        return true;
    }

    /// zc_motor is gone (service lost or timeout).
    void forget() {
        known_       = false;
        reverse_     = false;
        off_pending_ = false;
    }

    bool known() const { return known_; }
    bool reverse() const { return reverse_; }
    uint32_t last_sample_ms() const { return last_sample_ms_; }

private:
    bool     known_          = false;
    bool     reverse_        = false;
    bool     off_pending_    = false;
    uint32_t off_since_ms_   = 0;
    uint32_t last_sample_ms_ = 0;
};
