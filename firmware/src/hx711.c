#include "hx711.h"

#include "hardware/sync.h"
#include "pico/critical_section.h"
#include "pico/stdlib.h"

enum {
    DATA_PIN = 6, CLOCK_PIN = 7,
    SAMPLE_TIMEOUT_US = 1000000,
    RETRY_INTERVAL_US = 5000,
};

static int32_t last_sample;
static uint64_t last_sample_time, retry_time;
static critical_section_t sample_lock;

void hx711_init(void) {
    critical_section_init(&sample_lock);
    gpio_init(CLOCK_PIN);
    gpio_put(CLOCK_PIN, false);
    gpio_set_dir(CLOCK_PIN, GPIO_OUT);
    gpio_init(DATA_PIN);
    gpio_pull_up(DATA_PIN);
}

void hx711_poll(void) {
    if (gpio_get(DATA_PIN) || time_us_64() < retry_time) return;

    uint32_t bits = 0;
    // Keep interrupts from stretching PD_SCK high into power-down.
    const uint32_t saved = save_and_disable_interrupts();
    for (int bit = 0; bit < 24; ++bit) {
        gpio_put(CLOCK_PIN, true);
        busy_wait_us_32(1);
        bits = (bits << 1) | gpio_get(DATA_PIN);
        gpio_put(CLOCK_PIN, false);
        busy_wait_us_32(1);
    }
    // Pulse 25 selects channel A, gain 128 for the following conversion.
    gpio_put(CLOCK_PIN, true);
    busy_wait_us_32(1);
    gpio_put(CLOCK_PIN, false);
    restore_interrupts(saved);

    const uint64_t now = time_us_64();
    if (!gpio_get(DATA_PIN)) {
        // DOUT must return high while the converter acquires the next sample.
        retry_time = now + RETRY_INTERVAL_US;
        return;
    }
    int32_t sample = (int32_t)bits;
    if (bits & 0x800000u) sample -= 0x1000000;
    critical_section_enter_blocking(&sample_lock);
    last_sample = sample;
    last_sample_time = now;
    critical_section_exit(&sample_lock);
}

bool hx711_latest(int32_t *sample) {
    critical_section_enter_blocking(&sample_lock);
    const uint64_t sample_time = last_sample_time;
    const int32_t latest = last_sample;
    critical_section_exit(&sample_lock);
    if (!sample_time || time_us_64() - sample_time > SAMPLE_TIMEOUT_US) return false;
    *sample = latest;
    return true;
}
