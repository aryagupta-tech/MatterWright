import type { RP2040 } from "rp2040js";

/** A device on the I2C bus, seen one byte at a time. */
export interface I2cTarget {
  readonly address: number;
  /** Returns whether the device acknowledges its address. */
  begin(read: boolean): boolean;
  write(byte: number): boolean;
  read(): number;
  end(): void;
}

export interface I2cTransfer { t: number; address: number; read: boolean; acked: boolean; bytes: number[] }
const IC_INTR_MASK = 0x30, IC_SDA_HOLD = 0x7c, IC_DMA_CR = 0x88;

export type I2cFault = "none" | "hang";

/**
 * Connects targets to one of the chip's I2C controllers. Every step takes as
 * long as the bits need on the wire at the clock the firmware programmed.
 * `wired` says whether the controller currently reaches the wires.
 */
export class I2cBus {
  readonly targets: I2cTarget[] = [];
  onTransfer: (t: I2cTransfer) => void = () => {};
  /** Clock the firmware programmed, in Hz. */
  hz = 0;
  private fault: I2cFault = "none";
  private stuck: (() => void) | null = null;
  private active: I2cTarget | null = null;
  private record: I2cTransfer | null = null;
  private pending: () => void = () => {};

  constructor(chip: RP2040, instance: 0 | 1, wired: () => boolean) {
    const i2c = chip.i2c[instance]!;
    const alarm = chip.clock.createAlarm(() => this.pending());
    const after = (bits: number, stuck: () => void, action: () => void) => {
      if (this.fault === "hang") { this.stuck = stuck; return; }
      const cycles = i2c.sclHighPeriod + i2c.sclLowPeriod;
      this.hz = Math.round(chip.clkSys / cycles);
      this.pending = action;
      alarm.schedule((bits * cycles * 1e9) / chip.clkSys);
    };
    const finish = () => {
      this.active?.end();
      this.active = null;
      if (this.record) this.onTransfer(this.record);
      this.record = null;
    };
    // rp2040js 1.4.4 raises I2C interrupts but ignores writes to the mask that enables them.
    const { writeUint32 } = i2c;
    i2c.writeUint32 = function (offset, value) {
      if (offset === IC_DMA_CR || offset === IC_SDA_HOLD) return; // no effect on what is modelled
      if (offset !== IC_INTR_MASK) { writeUint32.call(this, offset, value); return; }
      this.intEnable = value & 0x1fff;
      this.checkInterrupts();
    };
    i2c.onStart = () => after(1, () => i2c.completeStart(), () => i2c.completeStart());
    i2c.onConnect = (address, mode) => after(9, () => i2c.completeConnect(false), () => {
      const read = mode === 1;
      const target = wired() ? this.targets.find((x) => x.address === address) : undefined;
      const acked = target?.begin(read) ?? false;
      this.active = acked ? target! : null;
      this.record = { t: chip.clock.nanos / 1e6, address, read, acked, bytes: [] };
      i2c.completeConnect(acked);
    });
    i2c.onWriteByte = (byte) => after(9, () => i2c.completeWrite(false), () => {
      this.record?.bytes.push(byte);
      i2c.completeWrite(this.active?.write(byte) ?? false);
    });
    i2c.onReadByte = () => after(9, () => i2c.completeRead(0xff), () => {
      const byte = this.active?.read() ?? 0xff;
      this.record?.bytes.push(byte);
      i2c.completeRead(byte);
    });
    i2c.onStop = () => after(1, () => { finish(); i2c.completeStop(); }, () => { finish(); i2c.completeStop(); });
  }

  /** "hang" models a device that holds the bus: transfers never finish. */
  setFault(fault: I2cFault): void {
    this.fault = fault;
    if (fault === "none" && this.stuck) {
      const resume = this.stuck;
      this.stuck = null;
      resume();
    }
  }
}
