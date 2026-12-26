import type { RP2040 } from "rp2040js";
import { type HidDescriptor, parseReportDescriptor } from "./hid.ts";

export interface UsbInterface { number: number; class: number; subClass: number; protocol: number; endpoints: { address: number; type: number; maxPacket: number; interval: number }[]; hidReportLength?: number }
export interface UsbDevice {
  vendorId: number;
  productId: number;
  manufacturer: string;
  product: string;
  serial: string;
  maxPowerMa: number;
  remoteWakeup: boolean;
  interfaces: UsbInterface[];
  hid?: { interface: number; endpoint: number; reportDescriptor: Uint8Array; parsed: HidDescriptor };
  serialPort?: { interface: number; endpointIn: number };
  raw: { device: Uint8Array; configuration: Uint8Array };
}

const TIMEOUT_MS = 200;
const u16 = (b: Uint8Array, at: number) => (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8);

/**
 * A small USB host attached to the emulated controller. It resets the bus,
 * enumerates the device the way an operating system does (address, descriptors,
 * strings, configuration, class requests) and then receives its reports.
 *
 * rp2040js emulates the controller at the level of whole transfers. Signalling,
 * packet errors, data toggles and polling intervals are not modelled.
 */
export class UsbHost {
  device: UsbDevice | null = null;
  error: string | null = null;
  onReport: (endpoint: number, data: Uint8Array) => void = () => {};
  onSerial: (data: Uint8Array) => void = () => {};
  onReady: () => void = () => {};
  private readonly usb: RP2040["usbCtrl"];
  private readonly alarm: { schedule(nanos: number): void; cancel(): void };
  private script: Generator<Transfer, void, Uint8Array> | null = null;
  private current: Transfer | null = null;
  private received: number[] = [];
  private answered = false;
  private statusArmed = false;

  constructor(chip: RP2040) {
    this.usb = chip.usbCtrl;
    this.alarm = chip.clock.createAlarm(() => this.onAlarm());
    this.usb.onUSBEnabled = () => this.usb.resetDevice();
    this.usb.onResetReceived = () => {
      this.device = null;
      this.script = this.enumerate();
      this.current = null;
      this.received = [];
      this.schedule(20); // recovery time a real host leaves after a reset
    };
    this.usb.onEndpointWrite = (endpoint, data) => this.onIn(endpoint, data);
    this.usb.onEndpointRead = (endpoint, size) => {
      if (endpoint !== 0) return; // nothing is ever sent to the serial port
      const data = this.current?.out && !this.statusArmed ? this.current.out.subarray(0, size) : new Uint8Array(0);
      this.statusArmed = true;
      this.usb.endpointReadDone(0, data);
      if (this.current && !this.current.out && this.current.length) this.finish(); // status stage of a read
    };
  }

  private schedule(ms: number): void { this.alarm.schedule(ms * 1e6); }

  private onAlarm(): void {
    if (this.current && !this.answered) this.fail(`The device did not answer ${this.current.name}`);
    else this.next(Uint8Array.from(this.received));
  }

  private fail(message: string): void {
    this.error ??= message;
    this.script = null;
    this.current = null;
    this.alarm.cancel();
  }

  private next(result: Uint8Array): void {
    if (!this.script) return;
    try {
      const step = this.script.next(result);
      if (step.done) { this.script = null; return; }
      this.current = step.value;
    } catch (e) {
      this.fail(e instanceof Error ? e.message : String(e));
      return;
    }
    this.received = [];
    this.answered = this.statusArmed = false;
    const { type, request, value, index, length, out } = this.current;
    const n = out?.length ?? length;
    this.schedule(TIMEOUT_MS);
    this.usb.sendSetupPacket(Uint8Array.of(type, request, value & 255, value >> 8, index & 255, index >> 8, n & 255, n >> 8));
  }

  /**
   * Leaves a frame between requests, so the device is done with the last one.
   * Data can still arrive meanwhile: rp2040js hands over a packet a little
   * after it told the firmware that the packet was sent.
   */
  private finish(): void {
    this.answered = true;
    this.schedule(1);
  }

  private onIn(endpoint: number, data: Uint8Array): void {
    if (endpoint === 0) {
      const c = this.current;
      if (!c) return;
      if (c.out || !c.length) this.finish(); // the empty packet that ends a write
      else this.received.push(...data); // the device then arms the status stage
      return;
    }
    if (endpoint === (this.device?.serialPort?.endpointIn ?? -1)) this.onSerial(data.slice());
    else if (endpoint === (this.device?.hid?.endpoint ?? -1)) this.onReport(endpoint, data.slice());
  }

  private *enumerate(): Generator<Transfer, void, Uint8Array> {
    const get = (name: string, kind: number, idx: number, length: number, index = 0, type = 0x80): Transfer => ({ name: `the ${name} request`, type, request: 6, value: (kind << 8) | idx, index, length });
    const set = (name: string, type: number, request: number, value: number, index = 0, out?: Uint8Array): Transfer => ({ name: `the ${name} request`, type, request, value, index, length: 0, ...(out ? { out } : {}) });

    yield get("first device descriptor", 1, 0, 64);
    yield set("set address", 0x00, 5, 5);
    const device = yield get("device descriptor", 1, 0, 18);
    if (device.length !== 18 || device[1] !== 1) throw new Error("The device descriptor is malformed");
    const head = yield get("configuration header", 2, 0, 9);
    const configuration = yield get("configuration descriptor", 2, 0, u16(head, 2));
    if (configuration.length !== u16(head, 2)) throw new Error("The configuration descriptor is shorter than it says");

    const strings: string[] = [];
    yield get("language list", 3, 0, 255);
    for (const at of [14, 15, 16]) {
      const id = device[at]!;
      const s = id ? yield get(`string ${id}`, 3, id, 255, 0x0409) : new Uint8Array(0);
      let text = "";
      for (let i = 2; i + 1 < Math.min(s.length, s[0] ?? 0); i += 2) text += String.fromCharCode(u16(s, i));
      strings.push(text);
    }

    const interfaces = parseInterfaces(configuration);
    const found: UsbDevice = {
      vendorId: u16(device, 8), productId: u16(device, 10), manufacturer: strings[0]!, product: strings[1]!, serial: strings[2]!,
      maxPowerMa: configuration[8]! * 2, remoteWakeup: !!(configuration[7]! & 0x20), interfaces, raw: { device, configuration },
    };
    yield set("set configuration", 0x00, 9, configuration[5]!);

    const hid = interfaces.find((i) => i.class === 3);
    if (hid) {
      const endpoint = hid.endpoints.find((e) => e.address & 0x80);
      if (!endpoint || !hid.hidReportLength) throw new Error("The HID interface has no input endpoint or report descriptor");
      yield set("set idle", 0x21, 0x0a, 0, hid.number);
      const reportDescriptor = yield get("HID report descriptor", 0x22, 0, hid.hidReportLength, hid.number, 0x81);
      if (reportDescriptor.length !== hid.hidReportLength) throw new Error("The HID report descriptor is shorter than it says");
      found.hid = { interface: hid.number, endpoint: endpoint.address & 15, reportDescriptor, parsed: parseReportDescriptor(reportDescriptor) };
    }
    const control = interfaces.find((i) => i.class === 2 && i.subClass === 2), data = interfaces.find((i) => i.class === 10);
    const bulkIn = data?.endpoints.find((e) => e.address & 0x80 && e.type === 2);
    this.device = found;
    if (control && bulkIn) {
      found.serialPort = { interface: control.number, endpointIn: bulkIn.address & 15 };
      yield set("set line coding", 0x21, 0x20, 0, control.number, Uint8Array.of(0x00, 0xc2, 0x01, 0x00, 0, 0, 8)); // 115200 8N1
      yield set("open port", 0x21, 0x22, 3, control.number);
    }
    this.onReady();
  }
}

interface Transfer { name: string; type: number; request: number; value: number; index: number; length: number; out?: Uint8Array }

function parseInterfaces(c: Uint8Array): UsbInterface[] {
  const out: UsbInterface[] = [];
  for (let i = 0; i < c.length; ) {
    const len = c[i]!, type = c[i + 1];
    if (len < 2 || i + len > c.length) throw new Error("The configuration descriptor is malformed");
    const last = out[out.length - 1];
    if (type === 4) out.push({ number: c[i + 2]!, class: c[i + 5]!, subClass: c[i + 6]!, protocol: c[i + 7]!, endpoints: [] });
    else if (type === 5 && last) last.endpoints.push({ address: c[i + 2]!, type: c[i + 3]! & 3, maxPacket: u16(c, i + 4), interval: c[i + 6]! });
    else if (type === 0x21 && last?.class === 3) last.hidReportLength = u16(c, i + 7);
    i += len;
  }
  return out;
}
