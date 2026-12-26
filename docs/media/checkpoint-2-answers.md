# Checkpoint 2 answers

Form: https://tally.so/r/q5Pq27 (due 26 December 2026, 11:59 PM IST). Not submitted by the agent.

Left for you: full name, email (the one you registered with), and the link to the 15-second recording.

## Which track are you building for?

Open Initiative (a suggestion: change it if you registered for another track)

## Project name

MatterWright

## What problem are you solving, and for whom?

Making a small custom USB device, like a desk controller or a room climate display, takes circuit design, 3D modelling and firmware skills, each with its own expert tools. Students, makers and small workshops in India can say exactly what they need in Hindi or Tamil, but cannot get from that sentence to files they can build from.

## What are you building to solve it?

A studio where you describe the device in your own language, by text or voice. It turns that into requirements, offers designs that fit, then generates a KiCad schematic and routed board, a CadQuery enclosure and compiled RP2040 firmware. Separate tools check each result, and you can press the keys in the browser with the real firmware running in an emulator. These are computer checks only; no device has been physically built yet. Code: https://github.com/aryagupta-tech/MatterWright Site (being set up): https://matterwright.aryabuilds.online

## Which Sarvam product or model are you using?

Sarvam 105B is the main one. Also Prism, Saaras, Bulbul, Mayura, Sarvam-Translate, Dictate and Document AI.

## What does it do in your project?

Sarvam 105B turns a brief into structured requirements, each marked with the words it came from or as an assumption, and turns later change requests into edits you preview before applying. Prism judges whether a request is safe to design, after fixed rules that already refuse things like mains voltage. Mayura and Sarvam-Translate handle the languages, Saaras takes spoken briefs, Bulbul reads replies aloud, Dictate takes bench notes and Document AI reads part datasheets.

## How have you connected it?

Our server calls the Sarvam APIs through one gateway (packages/ai/src/gateway.ts). In: the user's text or recording, for example a Tamil request to change to six buttons with rounder corners. Out: structured data that is validated before use, shown as requirements with their sources, or as a proposed change with its effect on the design. The design engines then build from that data, and separate tools check the result.

## Link to your 15-second recording of it working

Upload docs/media/matterwright-15s.mp4 and paste the link.
