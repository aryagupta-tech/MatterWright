#pragma once

void mw_buzzer_init(void);
// Starts one short beep. A beep that is still sounding starts over.
void mw_buzzer_beep(void);
void mw_buzzer_task(void);
