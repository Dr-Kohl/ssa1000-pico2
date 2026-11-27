#include "pico/stdlib.h"

// First bring-up: only the onboard LED is driven. Sensor and motor pins
// remain at their reset defaults until their wiring has been established.
int main(void) {
    stdio_init_all();
    const uint led_pin = PICO_DEFAULT_LED_PIN;
    gpio_init(led_pin);
    gpio_set_dir(led_pin, GPIO_OUT);

    while (true) {
        gpio_put(led_pin, 1);
        sleep_ms(500);
        gpio_put(led_pin, 0);
        sleep_ms(500);
    }
}
