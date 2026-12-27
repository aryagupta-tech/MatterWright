"""Names a binding may use, their USB HID usages and the text shown on the display."""
from __future__ import annotations

# USB HID Usage Tables, keyboard page (0x07): name -> (usage, text)
KEYS: dict[str, tuple[int, str]] = {
    **{chr(65 + i): (0x04 + i, chr(65 + i)) for i in range(26)},
    **{str((i + 1) % 10): (0x1E + i, str((i + 1) % 10)) for i in range(10)},
    **{f"F{n}": (0x3A + n - 1, f"F{n}") for n in range(1, 13)},
    **{f"F{n}": (0x68 + n - 13, f"F{n}") for n in range(13, 25)},
    "ENTER": (0x28, "Enter"), "ESC": (0x29, "Esc"), "BACKSPACE": (0x2A, "Backspace"), "TAB": (0x2B, "Tab"), "SPACE": (0x2C, "Space"),
    "MINUS": (0x2D, "-"), "EQUAL": (0x2E, "="), "LEFTBRACKET": (0x2F, "["), "RIGHTBRACKET": (0x30, "]"), "BACKSLASH": (0x31, "Backslash"),
    "SEMICOLON": (0x33, ";"), "QUOTE": (0x34, "'"), "GRAVE": (0x35, "`"), "COMMA": (0x36, ","), "PERIOD": (0x37, "."), "SLASH": (0x38, "/"),
    "PRINTSCREEN": (0x46, "Print"), "INSERT": (0x49, "Insert"), "HOME": (0x4A, "Home"), "PAGEUP": (0x4B, "Page up"),
    "DELETE": (0x4C, "Delete"), "END": (0x4D, "End"), "PAGEDOWN": (0x4E, "Page down"),
    "CAPSLOCK": (0x39, "Caps lock"), "NUMLOCK": (0x53, "Num lock"),
    "KPDIVIDE": (0x54, "Keypad /"), "KPMULTIPLY": (0x55, "Keypad *"), "KPMINUS": (0x56, "Keypad -"), "KPPLUS": (0x57, "Keypad +"), "KPENTER": (0x58, "Keypad enter"),
    **{f"KP{(i + 1) % 10}": (0x59 + i, f"Keypad {(i + 1) % 10}") for i in range(10)}, "KPDOT": (0x63, "Keypad ."),
    "RIGHT": (0x4F, "Right"), "LEFT": (0x50, "Left"), "DOWN": (0x51, "Down"), "UP": (0x52, "Up"),
}
ALIASES = {
    "RETURN": "ENTER", "ESCAPE": "ESC", "DEL": "DELETE", "SPACEBAR": "SPACE", "PGUP": "PAGEUP", "PGDN": "PAGEDOWN", "PRTSC": "PRINTSCREEN",
    "ARROWUP": "UP", "ARROWDOWN": "DOWN", "ARROWLEFT": "LEFT", "ARROWRIGHT": "RIGHT",
    "UPARROW": "UP", "DOWNARROW": "DOWN", "LEFTARROW": "LEFT", "RIGHTARROW": "RIGHT",
    "-": "MINUS", "=": "EQUAL", "[": "LEFTBRACKET", "]": "RIGHTBRACKET", "\\": "BACKSLASH", ";": "SEMICOLON", "'": "QUOTE",
    "`": "GRAVE", ",": "COMMA", ".": "PERIOD", "/": "SLASH", " ": "SPACE",
}
MODS = {"ctrl": (0x01, "Ctrl"), "shift": (0x02, "Shift"), "alt": (0x04, "Alt"), "gui": (0x08, "Super")}

# Consumer page (0x0C): usage name -> (usage, text)
MEDIA = {
    "volume_up": (0xE9, "Volume up"), "volume_down": (0xEA, "Volume down"), "mute": (0xE2, "Mute"), "play_pause": (0xCD, "Play / pause"),
    "next": (0xB5, "Next track"), "previous": (0xB6, "Previous track"), "stop": (0xB7, "Stop"),
}


def key_name(raw: str) -> str | None:
    """Canonical name for a key, or None when it is not one we know."""
    name = raw if len(raw) == 1 else raw.replace("_", "").replace("-", "").replace(" ", "")
    name = name.upper()
    name = ALIASES.get(name, name)
    return name if name in KEYS else None
