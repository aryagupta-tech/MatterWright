import { z } from "zod";
import { ApiFailure } from "./errors.ts";

export const MAX_CAPTURE = 8 * 1024 * 1024;
export const Reading = z.strictObject({
  procedureId: z.string().min(1).max(100), value: z.number().finite().nullish(),
  observation: z.string().trim().min(1).max(1000), pass: z.boolean().optional(),
  instrument: z.string().trim().max(100).nullish(), calibrationDue: z.iso.date().nullish(),
  conditions: z.string().trim().min(1).max(300),
});
export type ReadingInput = z.infer<typeof Reading>;

/** Treat captures as opaque, untrusted bytes. Signatures catch format mistakes,
 * they do not authenticate a measurement. Phones may append data after the end
 * of a JPEG, so only its start is fixed. */
export async function readCapture(file: File) {
  if (file.size > MAX_CAPTURE) throw new ApiFailure(413, "too_large", "Choose a photo up to 8 MB");
  const bytes = Buffer.from(await file.arrayBuffer());
  const png = bytes.length >= 45 && bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
    && bytes.subarray(12, 16).toString("hex") === "49484452" && bytes.subarray(-12).equals(Buffer.from("0000000049454e44ae426082", "hex"));
  const jpeg = bytes.length >= 20 && bytes.subarray(0, 3).toString("hex") === "ffd8ff" && bytes.includes(Buffer.from("ffd9", "hex"));
  if (!(png && file.type === "image/png") && !(jpeg && file.type === "image/jpeg")) {
    throw new ApiFailure(422, "invalid_capture", "Choose a PNG or JPEG photo or screenshot");
  }
  return { bytes, mediaType: png ? "image/png" as const : "image/jpeg" as const };
}
