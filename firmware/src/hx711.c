#include "hx711.h"

#include "hardware/sync.h"
#include "pico/stdlib.h"

enum {
    DATA_PIN = 6, CLOCK_PIN = 7,
    SAMPLE_TIMEOUT_US = 1000000,
    RETRY_INTERVAL_US = 5000,
};

static int32_t last_sample;
static uint64_t last_sample_time, retry_time;

void hx711_init(void) {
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
    last_sample = (int32_t)bits;
    if (bits & 0x800000u) last_sample -= 0x1000000;
    last_sample_time = now;
}

bool hx711_latest(int32_t *sample) {
    if (!last_sample_time || time_us_64() - last_sample_time > SAMPLE_TIMEOUT_US) return false;
    *sample = last_sample;
    return true;
}
