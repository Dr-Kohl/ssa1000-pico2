#include "pico/stdlib.h"
#include "pico/stdio_usb.h"
#include "hx711.h"

#include <inttypes.h>
#include <math.h>
#include <stdio.h>
#include <string.h>

enum {
    STEP_PIN = 2, DIR_PIN = 3, ENABLE_PIN = 4,
    MAX_STEPS = 2000, MAX_RATE = 400,
    START_RATE = 40, ACCELERATION = 300,
    STEP_HIGH_US = 100, DIR_ENABLE_SETUP_US = 5,
    LINK_TIMEOUT_US = 750000,
};

static int32_t position;
static int direction, target_rate, remaining, move_steps;
static float rate;
static bool jogging;
static uint64_t next_pulse, last_contact;
static const char *result = "ready";

static void output_pin(uint pin, bool level) {
    gpio_init(pin);
    gpio_put(pin, level);
    gpio_set_dir(pin, GPIO_OUT);
}

static void stop(const char *reason) {
    if (MOTOR_OUTPUTS) gpio_put(ENABLE_PIN, true);
    gpio_put(PICO_DEFAULT_LED_PIN, false);
    remaining = rate = 0;
    jogging = false;
    result = reason;
}

static void report(void) {
    int32_t sample;
    char scale[12] = "null";
    if (hx711_latest(&sample)) snprintf(scale, sizeof(scale), "%" PRId32, sample);
    printf("{\"type\":\"state\",\"outputs\":%s,\"position\":%" PRId32
           ",\"speed\":%d,\"remaining\":%d,\"maxRate\":%d,\"jog\":%s,"
           "\"direction\":%d,\"result\":\"%s\",\"hx711\":%s}\n",
           MOTOR_OUTPUTS ? "true" : "false", position, (int)(rate + 0.5f),
           remaining, MAX_RATE, jogging ? "true" : "false",
           (remaining || jogging) ? direction : 0, result, scale);
}

static bool moving(void) {
    return remaining > 0 || jogging;
}

static void set_direction(int sign) {
    direction = sign;
    if (MOTOR_OUTPUTS) gpio_put(DIR_PIN, sign > 0);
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
    next_pulse = last_contact + (uint64_t)(1000000.0f / rate);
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

// Parse bounded integers without scanf overflow on malformed input.
static bool parse_number(const char **cursor, int *value) {
    const char *p = *cursor;
    bool negative = *p == '-';
    if (negative) ++p;
    if (*p < '0' || *p > '9') return false;
    int number = 0;
    do {
        number = number * 10 + (*p++ - '0');
        if (number > MAX_STEPS) return false;
    } while (*p >= '0' && *p <= '9');
    *value = negative ? -number : number;
    *cursor = p;
    return true;
}

static void command(const char *line) {
    if (strcmp(line, "STATUS") == 0) {
        last_contact = time_us_64();
        report();
        return;
    }
    if (strcmp(line, "STOP") == 0) {
        stop("stopped");
        report();
        return;
    }
    if (!moving() && strcmp(line, "ZERO") == 0) {
        position = 0;
        result = "zeroed";
        report();
        return;
    }
    if (remaining == 0 && strncmp(line, "JOG ", 4) == 0) {
        const char *args = line + 4;
        int requested;
        if (parse_number(&args, &requested) && *args == '\0' &&
            requested >= -MAX_RATE && requested <= MAX_RATE && requested != 0) {
            if (jogging) {
                target_rate = requested;
                // A speed command can wake up a very slow jog promptly.
                const uint64_t wake = time_us_64() + 1000000u / START_RATE;
                if (wake < next_pulse) {
                    update_rate();
                    next_pulse = wake;
                }
            } else {
                start(requested, 0);
            }
            report();
            return;
        }
    }
    if (!moving() && strncmp(line, "MOVE ", 5) == 0) {
        const char *args = line + 5;
        int steps, new_rate;
        if (parse_number(&args, &steps) && *args == ' ' &&
            (++args, parse_number(&args, &new_rate)) && *args == '\0' &&
            steps != 0 && new_rate >= 1 && new_rate <= MAX_RATE &&
            (int64_t)position + steps >= INT32_MIN &&
            (int64_t)position + steps <= INT32_MAX) {
            const int sign = steps > 0 ? 1 : -1;
            start(new_rate * sign, steps * sign);
            report();
            return;
        }
    }
    puts("{\"type\":\"error\",\"message\":\"Invalid command or move already active\"}");
}

int main(void) {
    output_pin(PICO_DEFAULT_LED_PIN, false);
    if (MOTOR_OUTPUTS) {
        output_pin(ENABLE_PIN, true);
        output_pin(DIR_PIN, false);
        output_pin(STEP_PIN, false);
    }
    hx711_init();
    stdio_init_all();
    stdio_set_translate_crlf(&stdio_usb, false);
    char line[64];
    size_t length = 0;
    bool discard = false;

    while (true) {
        if (!stdio_usb_connected()) {
            if (moving()) stop("link_lost");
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
        const uint64_t now = time_us_64();
        if (moving() && now - last_contact >= LINK_TIMEOUT_US) stop("link_lost");
        if (moving() && now >= next_pulse &&
            ((direction > 0 && position == INT32_MAX) ||
             (direction < 0 && position == INT32_MIN))) stop("limit");
        if (moving() && now >= next_pulse) {
            if (MOTOR_OUTPUTS) {
                gpio_put(STEP_PIN, true);
                busy_wait_us_32(STEP_HIGH_US);
                gpio_put(STEP_PIN, false);
            }
            position += direction;
            if (!jogging && --remaining == 0) {
                stop("complete");
            } else {
                update_rate();
                const uint64_t interval = (uint64_t)(1000000.0f / rate);
                next_pulse += interval;
                if (next_pulse < now + DIR_ENABLE_SETUP_US + STEP_HIGH_US) {
                    next_pulse = now + interval;
                }
            }
        }
        // Leave room for the sensor transfer before the next motor pulse.
        if (!moving() || next_pulse > time_us_64() + 150) hx711_poll();
        sleep_us(50);
    }
}
