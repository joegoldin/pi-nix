"""Terminal palette and contrast helpers for the offline lookbook."""
import os
import re
import select
import sys
import time

ESC = '\x1b'
RESET = ESC + '[0m'
# Resolved from Pi's built-in dark and light userMessageBg tokens.
PI_DARK_USER_BG = (33, 59, 73)
PI_LIGHT_USER_BG = (223, 231, 236)
GRUVBOX = {'bg': (29, 32, 33), 'userBg': PI_DARK_USER_BG, 'fg': (235, 219, 178), 'accent': (142, 192, 124), 'ok': (184, 187, 38), 'warn': (250, 189, 47)}
LIGHT = {'bg': (250, 248, 244), 'userBg': PI_LIGHT_USER_BG, 'fg': (45, 45, 45), 'accent': (24, 101, 143), 'ok': (54, 105, 67), 'warn': (155, 79, 27)}


def probe(fd):
    queries = {'10': 'fg', '11': 'bg', '4;6': 'accent', '4;2': 'ok', '4;3': 'warn'}
    sys.stdout.write(''.join(f'{ESC}]{code};?{ESC}\\' for code in queries))
    sys.stdout.flush()
    deadline = time.monotonic() + 0.35
    data = b''
    colors = {}
    while len(colors) < len(queries) and (left := deadline - time.monotonic()) > 0 and select.select([fd], [], [], left)[0]:
        data += os.read(fd, 4096)
        for key, *rgb in re.findall(rb'\x1b\](10|11|4;[236]);rgb:([a-fA-F0-9]+)/([a-fA-F0-9]+)/([a-fA-F0-9]+)(?:\x07|\x1b\\)', data):
            colors[queries[key.decode()]] = tuple(round(int(c, 16) * 255 / (16 ** len(c) - 1)) for c in rgb)
    return colors


def mix(a, b, amount):
    return tuple(round(x + (y - x) * amount) for x, y in zip(a, b))


def luma(rgb):
    channels = [x / 255 for x in rgb]
    return sum(w * (x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4)
               for x, w in zip(channels, (0.2126, 0.7152, 0.0722)))


def contrast(a, b):
    high, low = sorted((luma(a), luma(b)), reverse=True)
    return (high + 0.05) / (low + 0.05)


def readable(ink, paper, fg, threshold=4.5):
    for n in range(11):
        candidate = mix(ink, fg, n / 10)
        if contrast(candidate, paper) >= threshold:
            return candidate
    return fg


def rgb(color, background=False):
    return f'{ESC}[{48 if background else 38};2;{color[0]};{color[1]};{color[2]}m'
