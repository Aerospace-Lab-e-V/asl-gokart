// Reverse gear from the zc_motor telemetry: no blinking from timing or single bad
// samples. Run: pio test -e native
#include <unity.h>
#include <core/motor_link.hpp>

void setUp() {}
void tearDown() {}

using T = MotorLinkTiming;

// The flicker bug: the sample is stamped inside rt.process(now), so it can be a
// millisecond newer than the loop's `now`. That must not count as a timeout.
static void test_sample_newer_than_now_is_not_a_timeout() {
    MotorLink link;
    TEST_ASSERT_TRUE(link.on_sample(true, 5001));
    TEST_ASSERT_FALSE(link.check_timeout(5000));
    TEST_ASSERT_TRUE(link.reverse());
    TEST_ASSERT_TRUE(link.known());
}

static void test_steady_reverse_at_10_hz_stays_on() {
    MotorLink link;
    TEST_ASSERT_TRUE(link.on_sample(true, 0));
    for (uint32_t t = 100; t < 10000; t += 100) {
        TEST_ASSERT_FALSE(link.check_timeout(t - 1));
        TEST_ASSERT_FALSE(link.on_sample(true, t));  // no change, so no model update
        TEST_ASSERT_FALSE(link.check_timeout(t));
        TEST_ASSERT_TRUE(link.reverse());
    }
}

static void test_timeout_after_silence() {
    MotorLink link;
    link.on_sample(true, 1000);
    TEST_ASSERT_FALSE(link.check_timeout(1000 + T::TIMEOUT_MS - 1));
    TEST_ASSERT_TRUE(link.check_timeout(1000 + T::TIMEOUT_MS));
    TEST_ASSERT_FALSE(link.reverse());
    TEST_ASSERT_FALSE(link.known());
    TEST_ASSERT_FALSE(link.check_timeout(1000 + 2 * T::TIMEOUT_MS));  // reported once
}

static void test_timeout_across_millis_wrap() {
    MotorLink link;
    link.on_sample(true, 0xFFFFFF00u);
    TEST_ASSERT_FALSE(link.check_timeout(0x00000010u));  // 0x110 ms later
    TEST_ASSERT_TRUE(link.check_timeout(0xFFFFFF00u + T::TIMEOUT_MS));
}

static void test_single_bad_sample_does_not_switch_off() {
    MotorLink link;
    link.on_sample(true, 0);
    TEST_ASSERT_FALSE(link.on_sample(false, 100));
    TEST_ASSERT_TRUE(link.reverse());
    TEST_ASSERT_FALSE(link.on_sample(true, 200));
    // The next glitch starts a fresh off delay.
    TEST_ASSERT_FALSE(link.on_sample(false, 300));
    TEST_ASSERT_FALSE(link.on_sample(false, 400));
    TEST_ASSERT_TRUE(link.reverse());
}

static void test_leaving_reverse_switches_off_after_delay() {
    MotorLink link;
    link.on_sample(true, 0);
    TEST_ASSERT_FALSE(link.on_sample(false, 100));
    TEST_ASSERT_FALSE(link.on_sample(false, 100 + T::REVERSE_OFF_DELAY_MS - 1));
    TEST_ASSERT_TRUE(link.on_sample(false, 100 + T::REVERSE_OFF_DELAY_MS));
    TEST_ASSERT_FALSE(link.reverse());
    TEST_ASSERT_FALSE(link.on_sample(false, 1000));
}

static void test_reverse_on_is_immediate_after_off() {
    MotorLink link;
    TEST_ASSERT_FALSE(link.on_sample(false, 0));  // first sample, already off
    TEST_ASSERT_TRUE(link.on_sample(true, 100));
    TEST_ASSERT_TRUE(link.reverse());
}

static void test_forget_then_sample_restores() {
    MotorLink link;
    link.on_sample(true, 0);
    link.forget();
    TEST_ASSERT_FALSE(link.reverse());
    TEST_ASSERT_TRUE(link.on_sample(true, 100));
}

int main(int, char**) {
    UNITY_BEGIN();
    RUN_TEST(test_sample_newer_than_now_is_not_a_timeout);
    RUN_TEST(test_steady_reverse_at_10_hz_stays_on);
    RUN_TEST(test_timeout_after_silence);
    RUN_TEST(test_timeout_across_millis_wrap);
    RUN_TEST(test_single_bad_sample_does_not_switch_off);
    RUN_TEST(test_leaving_reverse_switches_off_after_delay);
    RUN_TEST(test_reverse_on_is_immediate_after_off);
    RUN_TEST(test_forget_then_sample_restores);
    return UNITY_END();
}
