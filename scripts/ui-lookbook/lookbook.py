#!/usr/bin/env python3
"""Offline Pi style lookbook. All interactions are navigation, never Pi actions."""
import argparse
import time
import os
import re
import select
import shutil
import sys
import termios
import textwrap
import tty

from palette import ESC, RESET, GRUVBOX, LIGHT, PI_DARK_USER_BG, contrast, mix, probe, readable, rgb
from catalog import PAGES

PALETTES = (
    ('Gruvbox Dark Hard', GRUVBOX | {'choice': (131,165,152), 'context': (211,134,155), 'bad': (251, 73, 52)}),
    ('Light example', LIGHT | {'choice': (49,92,159), 'context': (123,74,136), 'bad': (160, 49, 41)}),
    ('Cool dark', {'bg': (24, 28, 40), 'userBg': PI_DARK_USER_BG, 'fg': (225, 231, 242), 'accent': (106, 193, 187), 'choice': (133,168,239), 'context': (190,157,216),
                   'ok': (123, 203, 156), 'bad': (247, 126, 145), 'warn': (242, 191, 105)}),
)
ANSI = re.compile(r'\x1b\[[0-9;]*m')


def wrap(text, width):
    return textwrap.wrap(text, width, replace_whitespace=False, break_on_hyphens=False) or ['']


def tool_summary(description, width):
    prefix = '  ⎿  '
    available = width - len(prefix)
    hint = ''
    if available >= 105:
        hint = ' · Ctrl+O to expand'
    elif available >= 49:
        hint = ' · Ctrl+O'
    preview = textwrap.shorten(description, min(85, available - len(hint)), placeholder='…')
    if preview.endswith('.…'):
        preview = preview[:-2] + '…'
    return prefix + preview + hint


def draw_panel(panel, width, palette, tick=0):
    title, tone, shape, live, body = panel
    if shape in ('chat-user', 'chat-assistant'):
        return draw_chat_message(panel, width, palette, tick)
    if isinstance(title, tuple):
        title = title[(tick // 36) % len(title)]
    attention = title in {'Goal · Your turn', 'Approval needed', 'Review d1'} or title.startswith('Question ·')
    if attention:
        tone = 'warn'
    bg, fg, accent = palette['bg'], palette['fg'], palette[tone]
    strong = shape == 'result' or attention
    tool = shape in ('tool-folded', 'tool-open')
    plain = shape == 'plain' or tool
    verdict = shape == 'result' and tone in ('ok', 'bad')
    # Expanded tool cards use the shared neutral panel, not a success tint.
    amount = .105 if shape == 'tool-open' or not plain else 0
    fill_ink = fg if tool else accent
    fill = mix(bg, fill_ink, amount)
    while contrast(fill, fg) < 4.5 and amount > 0:
        amount = max(0, amount - .04)
        fill = mix(bg, fill_ink, amount)
    edge = readable(mix(bg, accent, .71), fill, fg, 3) if strong else mix(fill, accent, .68)
    roles = {key: readable(value, fill, fg) for key, value in palette.items() if key != 'bg'}
    roles['muted'] = readable(mix(fill, fg, .68), fill, fg)
    roles['key'] = roles['choice']
    roles['sel'] = fg
    if verdict:
        roles[tone] = readable(mix(accent, fg, .38), fill, fg, 5.5)
    inner = width if plain else width - 4
    padded = lambda value: value.ljust(inner)
    def paint(value, color, bold=False):
        return rgb(color) + (ESC + '[1m' if bold else ESC + '[22m') + value
    paper = rgb(fill, True)
    band = rgb(mix(bg, accent, .14), True) if not plain else paper
    tl, h, tr, v, bl, br = '╭─╮│╰╯'
    space = width - (0 if plain else 5) - (2 if live else 0)
    text = title if len(title) <= space else title[:space-1].rstrip() + '…'
    if live:
        phase = tick % (len(text)+6)
        label = paint('⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'[phase % 10]+' ', roles['accent'], not plain) + ''.join(
            paint(ch, roles['accent'] if abs(i-phase+3)<3 else roles['muted'], not plain or i==phase-3) for i,ch in enumerate(text))
    elif tool:
        label = paint(text[:1], roles[tone]) + paint(text[1:], fg, True)
    else:
        label = paint(text, roles[tone], True)
    n = len(text) + (2 if live else 0)
    rows = [label + RESET] if plain else [band + paint(tl+h,edge) + paper + ' ' + label + ' ' + band + paint(h*(width-5-n)+tr,edge) + RESET]
    if shape == 'tool-folded':
        rows.append(paint(tool_summary(body, inner), roles['muted']) + RESET)
        return rows
    if shape == 'tool-open':
        rows[0] = paper + label + ' ' * (inner - n) + RESET
    for source in body.splitlines():
        role, sep, content = source.partition('|')
        if not sep:
            role, content = 'fg', source
        if plain and role == 'button':
            button = mix(fill, palette['choice'], .20)
            ink = readable(palette['choice'], button, fg)
            rows.extend(rgb(button, True) + paint(' ' + text + ' ', ink, True) + paper + RESET
                        for text in wrap(content, inner - 2))
            continue
        if tool:
            lines = textwrap.wrap(content, inner, subsequent_indent='     ', break_on_hyphens=False) or ['']
        else:
            lines = wrap(content, inner)
        for text in lines:
            if shape == 'tool-open':
                rows.append(paper + paint(padded(text), fg if role == 'key' else roles[role], role == 'key') + RESET)
            elif plain:
                rows.append(paint(text, roles[role], role == 'key') + RESET)
            else:
                selected = rgb(mix(fill, palette['choice'], .12), True) if role == 'sel' else paper
                rows.append(band + paint(v, edge) + paper + ' ' + selected
                            + paint(padded(text), fg if verdict and role == tone else roles[role], role in ('key', 'sel')) + paper
                            + ' ' + band + paint(v, edge) + RESET)
    if not plain:
        rows.append(band + paint(bl + h * (width - 2) + br, edge) + RESET)
    return rows


def draw_chat_message(panel, width, palette, tick):
    title, tone, shape, live, body = panel
    bg = palette['userBg'] if shape == 'chat-user' else palette['bg']
    paper = rgb(bg, True)
    lines = draw_panel((title, tone, 'plain', live, body), width - 4, palette | {'bg': bg}, tick)
    return [paper + '  ' + line.removesuffix(RESET) + ' ' * (width - 2 - len(ANSI.sub('', line))) + RESET
            for line in lines]


def draw_body(index, width, palette, tick=0):
    rows = []
    for panel in PAGES[index][2]:
        if rows: rows.append('')
        rows.extend(draw_panel(panel, width, palette, tick))
    return rows


def draw_index(index, width, palette):
    rows = []
    group = None
    selected = 0
    for i, (section, title, _) in enumerate(PAGES):
        if section != group:
            group = section
            rows.append(rgb(palette['accent']) + ESC + '[1m' + group + RESET)
        if i == index:
            selected = len(rows)
        fill = rgb(mix(palette['bg'], palette['accent'], .24), True) if i == index else ''
        fg = readable(palette['fg'], mix(palette['bg'], palette['accent'], .24), palette['fg']) if i == index else palette['fg']
        label = f'{"›" if i == index else " "} {i + 1:02d}  {title}'
        rows.append(fill + rgb(fg) + (ESC + '[1m' if i == index else '') + label[:width].ljust(width) + RESET)
    return rows, selected


def draw(index, width, palette, name, show_index, offset, height, tick=0):
    if width < 22 or height < 12:
        return ['Widen or raise pane'[:width]], 0
    width = min(width - 2, 128)
    section, story, _ = PAGES[index]
    title = 'PI LOOKBOOK  /  Semantic soft tints'
    meta = f'{index + 1:02d}/{len(PAGES):02d}  {section}  /  {story}  ·  {name}'
    if show_index:
        meta = f'Contents  ·  {name}'
    head = [rgb(palette['accent']) + ESC + '[1m' + line + RESET for line in wrap(title, width)]
    head += [rgb(palette['fg']) + line + RESET for line in wrap(meta, width)] + ['']
    body, selected = draw_index(index, width, palette) if show_index else (draw_body(index, width, palette, tick), 0)
    controls = '↑↓ Select  Enter Open  I Back  T Palette  Q Quit' if show_index else '←→ Page  ↑↓/Pg Scroll  I Contents  T Palette  Q Quit'
    footer = [rgb(palette['accent']) + line + RESET for line in wrap(controls, width)]
    room = max(1, height - len(head) - len(footer) - 1)
    if show_index:
        offset = max(0, selected - room // 2)
    offset = max(0, min(offset, len(body) - room))
    visible = body[offset:offset + room]
    if offset + room < len(body) and not show_index:
        footer[0] = rgb(palette['accent']) + (f'{offset+1}–{offset+room}/{len(body)} · ' + wrap(controls, width)[0])[:width] + RESET
    return head + visible + [''] * max(1, room - len(visible) + 1) + footer, offset


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--story', type=int, default=1, choices=range(1, len(PAGES) + 1))
    parser.add_argument('--static', action='store_true')
    args = parser.parse_args()
    index = args.story - 1
    if args.static or not sys.stdin.isatty():
        print('\n'.join(draw(index, 105, PALETTES[0][1], PALETTES[0][0], False, 0, 23)[0]))
        return
    fd = sys.stdin.fileno()
    saved = termios.tcgetattr(fd)
    tty.setcbreak(fd)
    try:
        colors = probe(fd)
        palettes = PALETTES + ((('Reported terminal colors', PALETTES[0][1] | colors),) if 'bg' in colors and 'fg' in colors else ())
        mode = 0
        show_index, offset = False, 0
        last = None
        prior = []
        sys.stdout.write(ESC + '[?1049h' + ESC + '[?1000h' + ESC + '[?1006h' + ESC + '[?25l')
        while True:
            width, height = shutil.get_terminal_size()
            state = (width, height, index, mode, show_index, offset)
            tick = int(time.monotonic()/.08) if not show_index and any(p[3] for p in PAGES[index][2]) else 0
            if state != last or tick:
                name, palette = palettes[mode]
                rows, offset = draw(index, width, palette, name, show_index, offset, height, tick)
                resized = not last or last[:2] != state[:2]
                last = (width, height, index, mode, show_index, offset)
                paper = rgb(palette['bg'], True)
                filled = [paper + ' ' + row.replace(RESET, RESET + paper) + ESC + '[K' + RESET for row in rows[:height]]
                sys.stdout.write((paper + ESC + '[2J' if resized else '') + ''.join(f'{ESC}[{i+1};1H'+r for i,r in enumerate(filled) if resized or i >= len(prior) or prior[i]!=r) + RESET)
                prior = filled
                sys.stdout.flush()
            if not select.select([fd], [], [], .08 if tick else .25)[0]:
                continue
            raw = os.read(fd, 128).lower()
            if not raw:
                break
            for key in re.findall(rb'\x1b(?:\[<?[0-9;]*[a-z~]|o[a-z])|.', raw, re.S):
                if key.startswith(b'\x1b[<'):
                    button = key[3:].split(b';')[0]
                    delta = {b'64': -1, b'65': 1}.get(button, 0)
                    if show_index: index = min(len(PAGES)-1, max(0,index+delta))
                    else: offset += 3*delta
                    continue
                if key in (b'q', b'\x04'):
                    return
                if key == b't':
                    mode = (mode + 1) % len(palettes)
                elif key == b'i' or key in (b'\r', b'\n', b'\x1b') and show_index:
                    show_index, offset = not show_index, 0
                elif key in (b'\x1b[c', b'\x1boc', b'l', b' ', b'n') or show_index and key in (b'\x1b[b', b'\x1bob', b'j'):
                    index, offset = (index + 1) % len(PAGES), 0
                elif key in (b'\x1b[d', b'\x1bod', b'h', b'p') or show_index and key in (b'\x1b[a', b'\x1boa', b'k'):
                    index, offset = (index - 1) % len(PAGES), 0
                elif key in (b'\x1b[5~', b'\x1b[a', b'\x1boa', b'k'):
                    offset -= max(1,height-6) if key == b'\x1b[5~' else 1
                elif key in (b'\x1b[6~', b'\x1b[b', b'\x1bob', b'j'):
                    offset += max(1,height-6) if key == b'\x1b[6~' else 1
    except KeyboardInterrupt:
        pass
    finally:
        termios.tcsetattr(fd, termios.TCSANOW, saved)
        print(RESET + ESC + '[?1006l' + ESC + '[?1000l' + ESC + '[?25h' + ESC + '[?1049l', end='', flush=True)


if __name__ == '__main__':
    main()
