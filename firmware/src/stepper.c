#include "hardware/sync.h"
#include "hardware/timer.h"
#include "pico/stdlib.h"
#include "pico/stdio_usb.h"
#include "pico/multicore.h"
#include "hx711.h"

#include <inttypes.h>
#include <math.h>
#include <stdio.h>
#include <string.h>

enum {
    STEP_PIN = 2, DIR_PIN = 3, ENABLE_PIN = 4,
    MAX_STEPS = 2000, MAX_RATE = 16000, // 1200 RPM at 800 pulses per turn.
    START_RATE = 40, ACCELERATION = 4000,
    STEP_HIGH_US = 5, STEP_LOW_US = 5,
    LINK_TIMEOUT_US = 750000,
};

// The alarm interrupt advances motion. Foreground access is interrupt-protected.
static volatile int32_t position;
static volatile int direction, target_rate, remaining, move_steps;
static volatile float rate;
static volatile bool jogging;
static volatile uint64_t next_pulse, last_contact;
static const char *volatile result = "ready";
static uint motor_alarm;
static float pulse_fraction;

static void hx711_task(void) {
    while (true) {
        hx711_poll();
        sleep_us(100);
    }
}

static void output_pin(uint pin, bool level) {
    gpio_init(pin);
    gpio_put(pin, level);
    gpio_set_dir(pin, GPIO_OUT);
}

static void stop(const char *reason) {
    hardware_alarm_cancel(motor_alarm);
    if (MOTOR_OUTPUTS) gpio_put(ENABLE_PIN, true);
    gpio_put(PICO_DEFAULT_LED_PIN, false);
    remaining = rate = 0;
    jogging = false;
    result = reason;
}

static void report(void) {
    const uint32_t interrupts = save_and_disable_interrupts();
    const int32_t reported_position = position;
    const int reported_rate = (int)(rate + 0.5f);
    const int reported_remaining = remaining;
    const bool reported_jog = jogging;
    const int reported_direction = (remaining || jogging) ? direction : 0;
    const char *reported_result = result;
    restore_interrupts(interrupts);

    int32_t sample;
    char scale[12] = "null";
    if (hx711_latest(&sample)) snprintf(scale, sizeof(scale), "%" PRId32, sample);
    printf("{\"type\":\"state\",\"outputs\":%s,\"position\":%" PRId32
           ",\"speed\":%d,\"remaining\":%d,\"maxRate\":%d,\"jog\":%s,"
           "\"direction\":%d,\"result\":\"%s\",\"hx711\":%s}\n",
           MOTOR_OUTPUTS ? "true" : "false", reported_position, reported_rate,
           reported_remaining, MAX_RATE, reported_jog ? "true" : "false",
           reported_direction, reported_result, scale);
}

static bool moving(void) {
    return remaining > 0 || jogging;
}

static void set_direction(int sign) {
    direction = sign;
    if (MOTOR_OUTPUTS) gpio_put(DIR_PIN, sign > 0);
}

static void schedule_pulse(uint64_t when) {
    next_pulse = when;
    if (hardware_alarm_set_target(motor_alarm, from_us_since_boot(when))) {
        hardware_alarm_force_irq(motor_alarm);
    }
}

static uint32_t pulse_interval(void) {
    const float period = 1000000.0f / rate + pulse_fraction;
    const uint32_t interval = (uint32_t)period;
    pulse_fraction = period - interval;
    return interval;
}

static void start(int signed_rate, int steps) {
    set_direction(signed_rate > 0 ? 1 : -1);
    target_rate = signed_rate;
    rate = fminf(START_RATE, fabsf((float)signed_rate));
    remaining = move_steps = steps;
    jogging = steps == 0;
    if (MOTOR_OUTPUTS) gpio_put(ENABLE_PIN, false);
    gpio_put(PICO_DEFAULT_LED_PIN, true);
    last_contact = time_us_64();
    pulse_fraction = 0.0f;
    schedule_pulse(last_contact + pulse_interval());
    result = "moving";
}

static void update_rate(void) {
    if (!jogging) {
        // Cap speed by the distance available to accelerate and to brake.
        const int traveled = move_steps - remaining;
        const int ramp_steps = traveled < remaining - 1 ? traveled : remaining - 1;
        const float cap = sqrtf(START_RATE * START_RATE + 2.0f * ACCELERATION * ramp_steps);
        rate = fminf(fabsf((float)target_rate), cap);
        return;
    }
    const float goal = fabsf((float)target_rate);
    const int target_direction = target_rate > 0 ? 1 : -1;
    if (target_direction != direction) {
        const float slowed = rate * rate - 2.0f * ACCELERATION;
        if (slowed <= START_RATE * START_RATE) {
            set_direction(target_direction);
            rate = fminf(START_RATE, goal);
        } else {
            rate = sqrtf(slowed);
        }
    } else if (rate < goal) {
        rate = fminf(goal, sqrtf(rate * rate + 2.0f * ACCELERATION));
    } else if (rate > goal) {
        rate = sqrtf(fmaxf(goal * goal, rate * rate - 2.0f * ACCELERATION));
    }
}

static void pulse_alarm(uint alarm_num) {
    (void)alarm_num;
    if (!moving()) return;

    const uint64_t now = time_us_64();
    if (now - last_contact >= LINK_TIMEOUT_US) {
        stop("link_lost");
        return;
    }
    if ((direction > 0 && position == INT32_MAX) ||
        (direction < 0 && position == INT32_MIN)) {
        stop("limit");
        return;
    }
    if (MOTOR_OUTPUTS) {
        gpio_put(STEP_PIN, true);
        busy_wait_us_32(STEP_HIGH_US);
        gpio_put(STEP_PIN, false);
    }
    position += direction;
    if (!jogging && --remaining == 0) {
        stop("complete");
        return;
    }

    update_rate();
    const uint32_t interval = pulse_interval();
    const uint64_t earliest = time_us_64() + STEP_LOW_US;
    const uint64_t due = next_pulse + interval;
    // If delayed, preserve the low time and direction setup rather than bunching pulses.
    schedule_pulse(due >= earliest ? due : earliest + interval);
}

// Parse bounded integers without scanf overflow on malformed input.
static bool parse_number(const char **cursor, int limit, int *value) {
    const char *p = *cursor;
    bool negative = *p == '-';
    if (negative) ++p;
    if (*p < '0' || *p > '9') return false;
    int number = 0;
    do {
        number = number * 10 + (*p++ - '0');
        if (number > limit) return false;
    } while (*p >= '0' && *p <= '9');
    *value = negative ? -number : number;
    *cursor = p;
    return true;
}

static bool handle_command(const char *line) {
    if (strcmp(line, "STATUS") == 0) {
        last_contact = time_us_64();
        return true;
    }
    if (strcmp(line, "STOP") == 0) {
        stop("stopped");
        return true;
    }
    if (!moving() && strcmp(line, "ZERO") == 0) {
        position = 0;
        result = "zeroed";
        return true;
    }
    if (remaining == 0 && strncmp(line, "JOG ", 4) == 0) {
        const char *args = line + 4;
        int requested;
        if (parse_number(&args, MAX_RATE, &requested) && *args == '\0' && requested != 0) {
            if (jogging) {
                target_rate = requested;
                // A speed command can wake up a very slow jog promptly.
                const uint64_t wake = time_us_64() + 1000000u / START_RATE;
                if (wake < next_pulse) {
                    update_rate();
                    schedule_pulse(wake);
                }
            } else {
                start(requested, 0);
            }
            return true;
        }
    }
    if (!moving() && strncmp(line, "MOVE ", 5) == 0) {
        const char *args = line + 5;
        int steps, new_rate;
        if (parse_number(&args, MAX_STEPS, &steps) && *args == ' ' &&
            (++args, parse_number(&args, MAX_RATE, &new_rate)) && *args == '\0' &&
            steps != 0 && new_rate >= 1 &&
            (int64_t)position + steps >= INT32_MIN &&
            (int64_t)position + steps <= INT32_MAX) {
            const int sign = steps > 0 ? 1 : -1;
            start(new_rate * sign, steps * sign);
            return true;
        }
    }
    return false;
}

static void command(const char *line) {
    const uint32_t interrupts = save_and_disable_interrupts();
    const bool accepted = handle_command(line);
    restore_interrupts(interrupts);

    if (accepted) report();
    else puts("{\"type\":\"error\",\"message\":\"Invalid command or move already active\"}");
}

int main(void) {
    output_pin(PICO_DEFAULT_LED_PIN, false);
    if (MOTOR_OUTPUTS) {
        output_pin(ENABLE_PIN, true);
        output_pin(DIR_PIN, false);
        output_pin(STEP_PIN, false);
    }
    hx711_init();
    multicore_launch_core1(hx711_task);
    motor_alarm = (uint)hardware_alarm_claim_unused(true);
    hardware_alarm_set_callback(motor_alarm, pulse_alarm);
    stdio_init_all();
    stdio_set_translate_crlf(&stdio_usb, false);
    char line[64];
    size_t length = 0;
    bool discard = false;

    while (true) {
        if (!stdio_usb_connected()) {
            const uint32_t interrupts = save_and_disable_interrupts();
            if (moving()) stop("link_lost");
            restore_interrupts(interrupts);
            length = 0;
            discard = false;
        } else {
            // Bound work per pass so bursts of serial data cannot starve motion.
            for (int i = 0; i < 32; ++i) {
                int ch = getchar_timeout_us(0);
                if (ch < 0) break;
                if (ch == '\n') {
                    if (!discard) {
                        if (length && line[length - 1] == '\r') --length;
                        line[length] = '\0';
                        command(line);
                    }
                    length = 0;
                    discard = false;
                } else if (ch == 0 || length == sizeof(line) - 1) {
                    discard = true;
                } else if (!discard) {
                    line[length++] = (char)ch;
                }
            }
        }
        const uint32_t interrupts = save_and_disable_interrupts();
        const uint64_t now = time_us_64();
        if (moving() && now - last_contact >= LINK_TIMEOUT_US) stop("link_lost");
        restore_interrupts(interrupts);
        sleep_us(50);
    }
}
