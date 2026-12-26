/** Reads a UF2 file into the flash image it describes. */
const RP2040_FAMILY = 0xe48bff56;
const FLASH_BASE = 0x10000000;
const FLASH_LIMIT = 16 * 1024 * 1024;

export interface FlashImage { blocks: { offset: number; data: Uint8Array }[]; bytes: number }

export function parseUf2(file: Uint8Array): FlashImage {
  if (!file.length || file.length % 512) throw new Error("Not a UF2 file: its size is not a multiple of 512 bytes");
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const count = file.length / 512;
  const blocks: FlashImage["blocks"] = [];
  let bytes = 0, announced = 0;
  for (let i = 0; i < count; i++) {
    const at = i * 512;
    const u32 = (o: number) => view.getUint32(at + o, true);
    if (u32(0) !== 0x0a324655 || u32(4) !== 0x9e5d5157 || u32(508) !== 0x0ab16f30) throw new Error(`Block ${i} is not a UF2 block`);
    const flags = u32(8), address = u32(12), size = u32(16);
    if (flags & 1) continue; // not meant for flash
    if (!(flags & 0x2000) || u32(28) !== RP2040_FAMILY) continue; // for another chip
    if (size > 476 || address < FLASH_BASE || address + size > FLASH_BASE + FLASH_LIMIT) throw new Error(`Block ${i} lies outside the RP2040 flash`);
    blocks.push({ offset: address - FLASH_BASE, data: file.slice(at + 32, at + 32 + size) });
    bytes += size;
    announced = u32(24);
  }
  if (!blocks.length) throw new Error("The UF2 file holds no RP2040 flash data");
  // A real chip waits for the missing blocks and never starts.
  if (blocks.length !== announced) throw new Error(`The UF2 file has ${blocks.length} of ${announced} blocks`);
  return { blocks, bytes };
}
