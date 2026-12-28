import { measures, type Design, type TestProcedure } from "@matterwright/ir";

/** Physical acceptance tests, derived from the IR. Written for a careful beginner. */
export function testPlan(d: Design): TestProcedure[] {
  const req = (...names: string[]) => d.requirements.filter((r) => r.metric && names.includes(r.metric.name)).map((r) => r.id);
  const has = (c: string) => d.components.some((x) => d.parts[x.partId]?.category === c);
  const sensors = d.components.map((x) => d.parts[x.partId]!).filter((p) => p?.category === "sensor");
  const labels = (block: string) => d.components.filter((c) => c.block === block && c.label && /^(SW|ENC)/.test(c.ref)).map((c) => c.label!);
  const out: TestProcedure[] = [
    { id: "visual", title: "Look for assembly faults", requirementIds: [], steps: ["Keep the USB cable unplugged.", "Compare the board with the assembly drawing.", "Look for solder bridges, missing parts and reversed parts."], measurement: null, instrument: null, safety: ["Do this before the first power-up"] },
    { id: "short-check", title: "Check for a short on 3.3 V", requirementIds: [], steps: ["Keep the USB cable unplugged.", "Set the multimeter to resistance.", "Measure between 3V3 and GND on the controller."], measurement: { name: "Resistance 3V3 to GND", unit: "ohm", min: 100 }, instrument: "Multimeter", safety: ["If the reading is below the limit, do not power the board"] },
    { id: "rail-voltage", title: "Measure the 3.3 V rail", requirementIds: req("supply_voltage_v"), steps: ["Plug the device into a USB port.", "Measure the voltage between 3V3 and GND."], measurement: { name: "3.3 V rail", unit: "V", min: 3.135, max: 3.465 }, instrument: "Multimeter", safety: ["Unplug at once if anything gets hot or smells"] },
    { id: "usb-current", title: "Measure the USB current", requirementIds: req("current_ma"), steps: ["Put a USB current meter between computer and device.", "Read the current while the device is in normal use."], measurement: { name: "Supply current", unit: "mA", min: 0, max: Math.min(250, ...d.requirements.flatMap(r => r.priority === "must" && r.metric?.name === "current_ma" && r.metric.op !== ">=" ? [r.metric.value] : [])) }, instrument: "USB current meter", safety: ["Unplug if the current is above the limit"] },
    { id: "fit", title: "Close the enclosure", requirementIds: [], steps: ["Fit the board and close the case.", "Tighten the screws by hand.", "Check that nothing is forced, bent or scraping."], measurement: null, instrument: null, safety: [] },
    { id: "usb-plug", title: "Fit the USB cable", requirementIds: [], steps: ["Plug the cable in through the opening.", "Check that the plug seats fully and does not touch the case."], measurement: null, instrument: null, safety: [] },
  ];
  if (has("switch")) out.push({ id: "buttons", title: "Press every button", requirementIds: req("button_count", "usb_hid"), steps: [`Press each button ten times: ${labels("buttons").join(", ")}.`, "Check that the computer reacts exactly once per press."], measurement: { name: "Missed or doubled presses", unit: "count", max: 0 }, instrument: null, safety: [] });
  if (d.firmware.matrix) out.push({ id: "many-keys", title: "Hold several keys together", requirementIds: [], steps: ["Open a keyboard tester on the computer.", "Hold three keys that form an L, for example the first two of one row and the first of the next row.", "Check that no fourth key shows up. Repeat in all four corners of the keyboard.", "Hold six letters or digits and check that all six show up."], measurement: { name: "Extra or missing keys", unit: "count", max: 0 }, instrument: null, safety: [] });
  if (has("encoder")) out.push({ id: "encoder", title: "Turn and press the knob", requirementIds: req("encoder_count"), steps: ["Turn ten clicks each way.", "Press the knob ten times.", "Count wrong or missing reactions."], measurement: { name: "Wrong or missing steps", unit: "count", max: 0 }, instrument: null, safety: [] });
  if (has("display")) out.push({ id: "display", title: "Read the display", requirementIds: req("display_count"), steps: ["Check that the title is visible, upright and fully inside the window."], measurement: null, instrument: null, safety: [] });
  if (sensors.some((p) => !measures(p, "light"))) out.push({ id: "climate", title: "Compare the temperature reading", requirementIds: req("temperature_sensor_count", "humidity_sensor_count"), steps: ["Leave the device on for 30 minutes next to a reference thermometer.", "Note the difference between both readings."], measurement: { name: "Temperature difference", unit: "°C", min: -2, max: 2 }, instrument: "Reference thermometer", safety: [] });
  if (sensors.some((p) => measures(p, "light"))) out.push({ id: "brightness", title: "Check the light reading", requirementIds: req("light_sensor_count"), steps: ["Note the reading in normal room light.", "Cover the light sensor window with your thumb for three seconds. The reading should fall.", "Shine a torch at the window. The reading should rise."], measurement: null, instrument: null, safety: [] });
  if (has("buzzer")) out.push({ id: "sound", title: "Listen to the buzzer", requirementIds: req("buzzer_count"), steps: ["Plug the device in. It should beep once.", ...(has("switch") || has("encoder") ? ["Press any control. It should beep once for every press and then stay silent."] : [])], measurement: null, instrument: null, safety: ["Keep the buzzer away from your ear"] });
  if (has("led")) out.push({ id: "lights", title: "Check the lights", requirementIds: req("led_count"), steps: ["Check that every light works and none flickers."], measurement: null, instrument: null, safety: [] });
  // One observation cannot establish multiple dimensions. Preserve the requested comparison.
  for (const axis of ["width", "depth", "height"] as const) {
    for (const r of d.requirements) {
      const m = r.metric;
      if (!m || m.name !== axis + "_mm" || r.priority !== "must") continue;
      out.push({
        id: `size-${axis}-${r.id}`, title: `Measure the outside ${axis}`, requirementIds: [r.id],
        steps: [`Measure the maximum ${axis} of the closed enclosure, including projections.`],
        measurement: { name: axis, unit: "mm", ...(m.op !== "<=" ? { min: m.value } : {}), ...(m.op !== ">=" ? { max: m.value } : {}) },
        instrument: "Caliper or ruler", safety: [],
      });
    }
  }
  return out;
}
