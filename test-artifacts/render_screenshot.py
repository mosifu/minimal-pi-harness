"""把真实 TTY 捕获的完成态帧重建为终端截图。

数据源：EV-R6-REAL-TTY.txt（真实模型驱动 runTui 时伪 TTY 流捕获的 ANSI 序列）。
说明：伪 TTY 流未开启颜色协商，ANSI 中不含颜色码；此处按 src/tui/format.ts
定义的语义着色。布局与文本全部来自真实捕获帧，未编造对话内容。
"""

import re
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "EV-R6-REAL-TTY.txt"
OUTPUT = ROOT / "TUI-CLAUDE-STYLE.png"

FONT_DIR = Path("C:/Windows/Fonts")
ASCII_FONT = FONT_DIR / "consola.ttf"
CJK_FONT = FONT_DIR / "msyh.ttc"


def extract_frame() -> list[str]:
    """取含输入提示的完成态帧（非 /exit 帧）。"""
    raw = SOURCE.read_text(encoding="utf-8", errors="replace")
    parts = re.split(r"\x1b\[1;1H\x1b\[J", raw)
    for part in parts:
        text = re.sub(r"\x1b\[[0-9;?]*[a-zA-Z]", "", part)
        if "输入任务" in text and "收到" in text:
            lines = text.splitlines()
            if len(lines) == 30:  # 精确匹配 30 行终端帧，排除含探针日志的首帧
                return lines
    raise ValueError("未找到完成态帧")


def color_of(line: str, col: int, ch: str) -> str:
    """按 format.ts 的角色语义着色。"""
    if "输入任务" in line:
        return "#4ade80" if col == 1 else "#9ca3af"
    if line.lstrip().startswith(">"):
        return "#4ade80" if col == 1 else "#e5e5e5"
    if line.lstrip().startswith("●"):
        return "#fbbf24"
    if " ctx [" in line:
        return "#8b8b8b"
    return "#d4d4d4"


def draw_text_line(draw, y: int, line: str, fonts, cw: int,
                   start_col: int = 0, force_color: str | None = None):
    """逐字符绘制：ASCII 用 Consolas，中文用微软雅黑（占两格）。"""
    ascii_font, cjk_font = fonts
    col = start_col
    for ch in line:
        font = cjk_font if ord(ch) > 0x2E80 else ascii_font
        color = force_color or color_of(line, col, ch)
        draw.text((14 + col * cw, y), ch, font=font, fill=color)
        col += 2 if ord(ch) > 0x2E80 else 1


def draw_status(draw, y: int, line: str, fonts, cw: int):
    """状态栏：进度条用矩形绘制，避免块字符字体回退异常。"""
    match = re.search(r"\[([█░]+)\]", line)
    if not match:
        draw_text_line(draw, y, line, fonts, cw, force_color="#8b8b8b")
        return
    before, bar, after = line[:match.start()], match.group(1), line[match.end():]
    draw_text_line(draw, y, before, fonts, cw, force_color="#8b8b8b")
    col = len(before)
    for ch in bar:
        x = 14 + col * cw
        if ch == "█":
            draw.rectangle([x, y + 3, x + cw - 2, y + 16], fill="#6b7280")
        else:
            draw.rectangle([x, y + 3, x + cw - 2, y + 16], outline="#3f3f46")
        col += 1
    draw_text_line(draw, y, after, fonts, cw, start_col=col, force_color="#8b8b8b")


def main():
    lines = extract_frame()
    size, pad_top, title_h = 16, 14, 34
    ascii_font = ImageFont.truetype(str(ASCII_FONT), size)
    cjk_font = ImageFont.truetype(str(CJK_FONT), size)
    fonts = (ascii_font, cjk_font)
    cw = int(ascii_font.getlength("M"))
    lh = int(size * 1.35)

    # 画布宽度按最长行（状态栏）计算，避免截断
    max_cols = max(len(re.sub(r"[█░]", "#", line)) + 4 for line in lines)
    width = 14 * 2 + cw * max_cols
    height = title_h + pad_top + lh * len(lines) + 14

    img = Image.new("RGB", (width, height), "#111111")
    draw = ImageDraw.Draw(img)
    draw.rectangle([0, 0, width, title_h - 1], fill="#202020")
    for i, color in enumerate(["#ff5f57", "#febc2e", "#28c840"]):
        x = 14 + i * 20
        draw.ellipse([x, 11, x + 10, 21], fill=color)
    draw.text((84, 8), "minipi - dashscope/deepseek-v4.1-flash-1017",
              font=ascii_font, fill="#a3a3a3")

    for i, line in enumerate(lines):
        y = title_h + pad_top + i * lh
        if not line.strip():
            continue
        if " ctx [" in line:
            draw_status(draw, y, line, fonts, cw)
        else:
            draw_text_line(draw, y, line, fonts, cw)

    img.save(OUTPUT)
    print(f"已生成 {OUTPUT} ({width}x{height}, {len(lines)} 行)")


if __name__ == "__main__":
    main()
