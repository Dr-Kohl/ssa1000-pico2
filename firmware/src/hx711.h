#ifndef SSA1000_HX711_H
#define SSA1000_HX711_H

#include <stdbool.h>
#include <stdint.h>

void hx711_init(void);
void hx711_poll(void);
bool hx711_latest(int32_t *sample);

#endif
