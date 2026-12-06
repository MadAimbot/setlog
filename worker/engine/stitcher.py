#!/usr/bin/env python3
"""
Setlog Schnitt-Engine (Multi-Gruppen-Edition, 3×3h-Zeitfenster)
- Schneidet pro Gruppe und Tag bis zu 3 Kapitel: Mittags, Nachmittags, Abends
- Dynamisches 9:16 Split-Screen-Raster für 1 bis 9 Personen gleichzeitig
- Intelligenter Mikrofon-Mix, platzsparende Mac-Archivierung & Jahresfilm
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

BASE_DIR = Path(__file__).resolve().parent.parent
CONFIG_PATH = BASE_DIR / "config.json"
STORAGE_DIR = BASE_DIR / "storage"
RAW_DIR = STORAGE_DIR / "raw"
ARCHIVE_DIR = STORAGE_DIR / "archive"
DAILY_OUT_DIR = STORAGE_DIR / "movies" / "daily"
YEARLY_OUT_DIR = STORAGE_DIR / "movies" / "yearly"

WINDOW_ORDER = ["midday", "afternoon", "evening"]
WINDOW_UPPER = {
    "midday": "MITTAGS",
    "afternoon": "NACHMITTAGS",
    "evening": "ABENDS",
}
APPLE_PALETTE = [
    "#FF6B6B", "#4ECDC4", "#FFD166", "#A78BFA",
    "#38BDF8", "#34D399", "#FB923C", "#F472B6", "#60A5FA",
]


def get_ffmpeg_exe() -> str:
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        found = shutil.which("ffmpeg") or "/opt/homebrew/bin/ffmpeg"
        if Path(found).exists():
            return found
        raise RuntimeError("FFmpeg wurde nicht gefunden. Bitte in .venv imageio-ffmpeg installieren.")


FFMPEG = get_ffmpeg_exe()


@dataclass
class ClipInfo:
    friend: str
    color: str
    window_id: str
    date: str
    path: Path
    duration: float
    has_audio: bool
    mean_volume_db: float


def load_config() -> dict:
    return json.loads(CONFIG_PATH.read_text(encoding="utf-8"))


def pick_color_for_name(name: str, known_colors: dict[str, str]) -> str:
    if name in known_colors:
        return known_colors[name]
    idx = int(hashlib.md5(name.encode("utf-8")).hexdigest()[:8], 16) % len(APPLE_PALETTE)
    return APPLE_PALETTE[idx]


def load_font(size: int, bold: bool = True) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates = (
        [
            "/System/Library/Fonts/SFNS.ttf",
            "/System/Library/Fonts/HelveticaNeue.ttc",
            "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
        ]
        if bold
        else [
            "/System/Library/Fonts/SFNS.ttf",
            "/System/Library/Fonts/HelveticaNeue.ttc",
            "/System/Library/Fonts/Supplemental/Arial.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
        ]
    )
    for fp in candidates:
        if Path(fp).exists():
            try:
                return ImageFont.truetype(fp, size=size)
            except Exception:
                continue
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def hex_to_rgba(hex_color: str, alpha: int = 255) -> tuple[int, int, int, int]:
    h = hex_color.lstrip("#")
    if len(h) != 6:
        return (251, 146, 60, alpha)
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), alpha)


def probe_clip(path: Path, friend: str, color: str, date_str: str, window_id: str) -> ClipInfo:
    proc = subprocess.run(
        [FFMPEG, "-hide_banner", "-i", str(path), "-af", "volumedetect", "-f", "null", "-"],
        capture_output=True,
        text=True,
    )
    stderr = proc.stderr or ""

    dur = 5.0
    m_dur = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", stderr)
    if m_dur:
        dur = int(m_dur.group(1)) * 3600 + int(m_dur.group(2)) * 60 + float(m_dur.group(3))

    has_audio = bool(re.search(r"Stream #\d+:\d+.*Audio:", stderr))
    mean_vol = -91.0
    m_vol = re.search(r"mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB", stderr)
    if m_vol:
        mean_vol = float(m_vol.group(1))

    return ClipInfo(
        friend=friend,
        color=color,
        window_id=window_id,
        date=date_str,
        path=path,
        duration=max(0.5, dur),
        has_audio=has_audio,
        mean_volume_db=mean_vol,
    )


def compute_grid_cells(n: int, width: int = 1080, height: int = 1920) -> list[tuple[int, int, int, int]]:
    """9:16 Split-Screen-Raster für 1 bis 9 Personen (alle Maße gerade für H.264)."""
    w2 = (width // 2) & ~1
    w3 = (width // 3) & ~1
    h2 = (height // 2) & ~1
    h3 = (height // 3) & ~1

    if n <= 1:
        return [(0, 0, width, height)]
    if n == 2:
        return [(0, 0, width, h2), (0, h2, width, height - h2)]
    if n == 3:
        return [(0, 0, w2, h2), (w2, 0, width - w2, h2), (0, h2, width, height - h2)]
    if n == 4:
        return [(0, 0, w2, h2), (w2, 0, width - w2, h2), (0, h2, w2, height - h2), (w2, h2, width - w2, height - h2)]
    if n == 5:
        return [
            (0, 0, w2, h3), (w2, 0, width - w2, h3),
            (0, h3, w2, h3), (w2, h3, width - w2, h3),
            (0, h3 * 2, width, height - h3 * 2),
        ]
    if n == 6:
        return [
            (0, 0, w2, h3), (w2, 0, width - w2, h3),
            (0, h3, w2, h3), (w2, h3, width - w2, h3),
            (0, h3 * 2, w2, height - h3 * 2), (w2, h3 * 2, width - w2, height - h3 * 2),
        ]
    if n == 7:
        return [
            (0, 0, w2, h3), (w2, 0, width - w2, h3),
            (0, h3, w2, h3), (w2, h3, width - w2, h3),
            (0, h3 * 2, w3, height - h3 * 2), (w3, h3 * 2, w3, height - h3 * 2), (w3 * 2, h3 * 2, width - w3 * 2, height - h3 * 2),
        ]
    if n == 8:
        return [
            (0, 0, w2, h3), (w2, 0, width - w2, h3),
            (0, h3, w3, h3), (w3, h3, w3, h3), (w3 * 2, h3, width - w3 * 2, h3),
            (0, h3 * 2, w3, height - h3 * 2), (w3, h3 * 2, w3, height - h3 * 2), (w3 * 2, h3 * 2, width - w3 * 2, height - h3 * 2),
        ]
    # 9+ Personen -> 3×3 Grid
    return [
        (0, 0, w3, h3), (w3, 0, w3, h3), (w3 * 2, 0, width - w3 * 2, h3),
        (0, h3, w3, h3), (w3, h3, w3, h3), (w3 * 2, h3, width - w3 * 2, h3),
        (0, h3 * 2, w3, height - h3 * 2), (w3, h3 * 2, w3, height - h3 * 2), (w3 * 2, h3 * 2, width - w3 * 2, height - h3 * 2),
    ]


def render_overlay_png(
    out_png: Path,
    clips: list[ClipInfo],
    cells: list[tuple[int, int, int, int]],
    header_label: str,
    width: int = 1080,
    height: int = 1920,
) -> None:
    img = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    if len(cells) > 1:
        for (x, y, w, h) in cells:
            draw.rectangle([x, y, x + w - 1, y + h - 1], outline=(0, 0, 0, 240), width=5)

    name_font = load_font(30 if len(cells) <= 4 else 24, bold=True)
    for clip, (x, y, w, h) in zip(clips, cells):
        label = clip.friend
        bbox = draw.textbbox((0, 0), label, font=name_font)
        tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]

        pad_x, pad_y = 18, 10
        dot_r = 7
        pill_w = pad_x * 2 + dot_r * 2 + 10 + tw
        pill_h = th + pad_y * 2 + 4

        px = x + 18
        py = y + h - pill_h - (24 if y + h < height else 42)

        draw.rounded_rectangle(
            [px, py, px + pill_w, py + pill_h],
            radius=pill_h // 2,
            fill=(14, 14, 18, 195),
            outline=(255, 255, 255, 50),
            width=2,
        )
        cx = px + pad_x + dot_r
        cy = py + pill_h // 2
        draw.ellipse([cx - dot_r, cy - dot_r, cx + dot_r, cy + dot_r], fill=hex_to_rgba(clip.color))
        draw.text((cx + dot_r + 10, py + pad_y - 1), label, font=name_font, fill=(255, 255, 255, 255))

    top_font = load_font(31, bold=True)
    tb = draw.textbbox((0, 0), header_label, font=top_font)
    ttw, tth = tb[2] - tb[0], tb[3] - tb[1]
    t_pw = ttw + 52
    t_ph = tth + 26
    t_px = (width - t_pw) // 2
    t_py = 54

    draw.rounded_rectangle(
        [t_px, t_py, t_px + t_pw, t_py + t_ph],
        radius=t_ph // 2,
        fill=(14, 14, 18, 212),
        outline=(255, 214, 10, 95),
        width=2,
    )
    draw.text((t_px + 26, t_py + 11), header_label, font=top_font, fill=(255, 214, 10, 255))
    img.save(out_png, "PNG")


def render_title_card_segment(
    out_mp4: Path,
    tag_label: str,
    title: str,
    subtitle: str,
    friends_present: list[tuple[str, str]],
    duration: float = 1.9,
    width: int = 1080,
    height: int = 1920,
    fps: int = 30,
) -> None:
    img = Image.new("RGBA", (width, height), (0, 0, 0, 255))
    draw = ImageDraw.Draw(img)

    f_small = load_font(28, bold=True)
    f_big = load_font(84, bold=True)
    f_sub = load_font(36, bold=False)

    tag = f"●  {tag_label.upper()}"
    b_tag = draw.textbbox((0, 0), tag, font=f_small)
    draw.text(((width - (b_tag[2] - b_tag[0])) // 2, height // 2 - 205), tag, font=f_small, fill=(255, 214, 10, 255))

    b_title = draw.textbbox((0, 0), title, font=f_big)
    draw.text(((width - (b_title[2] - b_title[0])) // 2, height // 2 - 130), title, font=f_big, fill=(255, 255, 255, 255))

    b_sub = draw.textbbox((0, 0), subtitle, font=f_sub)
    draw.text(((width - (b_sub[2] - b_sub[0])) // 2, height // 2 - 15), subtitle, font=f_sub, fill=(161, 161, 170, 255))

    if friends_present:
        f_chip = load_font(28, bold=True)
        names_line = "  ·  ".join(name for name, _ in friends_present)
        b_names = draw.textbbox((0, 0), names_line, font=f_chip)
        if (b_names[2] - b_names[0]) > width - 140 and len(friends_present) > 4:
            mid = (len(friends_present) + 1) // 2
            l1 = "  ·  ".join(n for n, _ in friends_present[:mid])
            l2 = "  ·  ".join(n for n, _ in friends_present[mid:])
            b1 = draw.textbbox((0, 0), l1, font=f_chip)
            b2 = draw.textbbox((0, 0), l2, font=f_chip)
            draw.text(((width - (b1[2] - b1[0])) // 2, height // 2 + 95), l1, font=f_chip, fill=(235, 235, 245, 220))
            draw.text(((width - (b2[2] - b2[0])) // 2, height // 2 + 140), l2, font=f_chip, fill=(235, 235, 245, 220))
        else:
            draw.text(((width - (b_names[2] - b_names[0])) // 2, height // 2 + 105), names_line, font=f_chip, fill=(235, 235, 245, 220))

    with tempfile.TemporaryDirectory() as tmp:
        card_png = Path(tmp) / "title.png"
        img.convert("RGB").save(card_png, "PNG")
        cmd = [
            FFMPEG, "-y", "-hide_banner",
            "-loop", "1", "-t", f"{duration:.2f}", "-i", str(card_png),
            "-f", "lavfi", "-t", f"{duration:.2f}", "-i", "anullsrc=r=44100:cl=stereo",
            "-vf", f"fps={fps},format=yuv420p,fade=t=in:st=0:d=0.30,fade=t=out:st={max(0.1, duration - 0.30):.2f}:d=0.30",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "21",
            "-c:a", "aac", "-b:a", "128k",
            "-shortest",
            str(out_mp4),
        ]
        subprocess.run(cmd, check=True, capture_output=True)


def render_split_window_segment(
    clips: list[ClipInfo],
    out_mp4: Path,
    header_label: str,
    target_duration: float = 5.0,
    start_offset: float = 0.0,
    width: int = 1080,
    height: int = 1920,
    fps: int = 30,
) -> None:
    clips = clips[:9]
    n = len(clips)
    cells = compute_grid_cells(n, width, height)

    longest_real = max((max(0.5, c.duration - start_offset) for c in clips), default=target_duration)
    seg_dur = max(1.5, min(target_duration, longest_real))

    with tempfile.TemporaryDirectory() as tmp:
        overlay_png = Path(tmp) / "hud.png"
        render_overlay_png(overlay_png, clips, cells, header_label, width, height)

        inputs: list[str] = []
        for c in clips:
            inputs += ["-i", str(c.path)]
        inputs += ["-loop", "1", "-t", f"{seg_dur:.2f}", "-i", str(overlay_png)]

        vf_parts: list[str] = [f"color=c=#000000:s={width}x{height}:r={fps}:d={seg_dur:.2f}[base]"]

        prev_bg = "base"
        for i, (clip, (x, y, cw, ch)) in enumerate(zip(clips, cells)):
            max_seek = max(0.0, clip.duration - seg_dur)
            actual_start = min(start_offset, max_seek)
            vf_parts.append(
                f"[{i}:v]setpts=PTS-STARTPTS,trim=start={actual_start:.2f}:duration={seg_dur:.2f},setpts=PTS-STARTPTS,"
                f"fps={fps},scale={cw}:{ch}:force_original_aspect_ratio=increase,crop={cw}:{ch},setsar=1,"
                f"tpad=stop_mode=clone:stop_duration={seg_dur:.2f},trim=0:{seg_dur:.2f}[v{i}]"
            )
            next_bg = f"bg{i}"
            vf_parts.append(f"[{prev_bg}][v{i}]overlay={x}:{y}:shortest=1[{next_bg}]")
            prev_bg = next_bg

        vf_parts.append(
            f"[{prev_bg}][{n}:v]overlay=0:0:format=auto,format=yuv420p,"
            f"fade=t=in:st=0:d=0.12,fade=t=out:st={max(0.1, seg_dur - 0.12):.2f}:d=0.12[vout]"
        )

        audio_clips = [(i, c) for i, c in enumerate(clips) if c.has_audio]
        if not audio_clips:
            inputs += ["-f", "lavfi", "-t", f"{seg_dur:.2f}", "-i", "anullsrc=r=44100:cl=stereo"]
            silence_idx = n + 1
            vf_parts.append(f"[{silence_idx}:a]atrim=0:{seg_dur:.2f},asetpts=PTS-STARTPTS[aout]")
        else:
            loudest_idx = max(audio_clips, key=lambda pair: pair[1].mean_volume_db)[0]
            a_labels = []
            for i, c in audio_clips:
                max_seek = max(0.0, c.duration - seg_dur)
                actual_start = min(start_offset, max_seek)
                weight = 1.0 if (len(audio_clips) == 1 or i == loudest_idx) else 0.42
                vf_parts.append(
                    f"[{i}:a]asetpts=PTS-STARTPTS,atrim=start={actual_start:.2f}:duration={seg_dur:.2f},asetpts=PTS-STARTPTS,"
                    f"aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,"
                    f"volume={weight:.2f},apad,atrim=0:{seg_dur:.2f}[a{i}]"
                )
                a_labels.append(f"[a{i}]")

            if len(a_labels) == 1:
                vf_parts.append(f"{a_labels[0]}alimiter=limit=0.92[aout]")
            else:
                joined = "".join(a_labels)
                vf_parts.append(
                    f"{joined}amix=inputs={len(a_labels)}:duration=first:dropout_transition=0:normalize=0,"
                    f"alimiter=limit=0.92[aout]"
                )

        cmd = [
            FFMPEG, "-y", "-hide_banner",
            *inputs,
            "-filter_complex", ";".join(vf_parts),
            "-map", "[vout]", "-map", "[aout]",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "22",
            "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "128k",
            "-t", f"{seg_dur:.2f}",
            str(out_mp4),
        ]
        subprocess.run(cmd, check=True, capture_output=True)


def concat_segments(segments: list[Path], out_mp4: Path) -> None:
    out_mp4.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        list_file = Path(tmp) / "concat.txt"
        lines = [f"file '{seg.resolve().as_posix()}'" for seg in segments]
        list_file.write_text("\n".join(lines) + "\n", encoding="utf-8")

        cmd = [
            FFMPEG, "-y", "-hide_banner",
            "-f", "concat", "-safe", "0", "-i", str(list_file),
            "-c", "copy",
            "-movflags", "+faststart",
            str(out_mp4),
        ]
        subprocess.run(cmd, check=True, capture_output=True)


def group_dirs(group_id: str | None) -> tuple[Path, Path, Path, Path]:
    if not group_id:
        return RAW_DIR, ARCHIVE_DIR, DAILY_OUT_DIR, YEARLY_OUT_DIR
    return (
        RAW_DIR / group_id,
        ARCHIVE_DIR / group_id,
        DAILY_OUT_DIR / group_id,
        YEARLY_OUT_DIR / group_id,
    )


def archive_raw_clips_for_day(date_str: str, cfg: dict, group_id: str | None = None, clean_raw: bool = False) -> None:
    raw_root, arch_root, _, _ = group_dirs(group_id)
    raw_day = raw_root / date_str
    if not raw_day.exists():
        return

    arch_day = arch_root / date_str
    arch_day.mkdir(parents=True, exist_ok=True)
    arch_h = int(cfg.get("video", {}).get("archive_height", 720))
    clip_dur = float(cfg.get("clip_duration_seconds", 5))

    for win_id in WINDOW_ORDER:
        win_dir = raw_day / win_id
        if not win_dir.exists():
            continue
        for src in sorted(win_dir.iterdir()):
            if src.name.startswith(".") or not src.is_file() or src.suffix.lower() not in (".mp4", ".webm", ".mov", ".m4v"):
                continue
            dst = arch_day / f"{win_id}_{src.stem}.mp4"
            if dst.exists() and dst.stat().st_mtime >= src.stat().st_mtime:
                if clean_raw:
                    src.unlink(missing_ok=True)
                continue

            cmd = [
                FFMPEG, "-y", "-hide_banner",
                "-i", str(src),
                "-t", f"{clip_dur:.2f}",
                "-vf", f"scale=-2:{arch_h},fps=30,format=yuv420p",
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "27",
                "-c:a", "aac", "-b:a", "96k",
                "-movflags", "+faststart",
                str(dst),
            ]
            res = subprocess.run(cmd, capture_output=True)
            if res.returncode == 0 and clean_raw:
                src.unlink(missing_ok=True)


def collect_day_clips(
    date_str: str,
    cfg: dict,
    group_id: str | None = None,
    color_overrides: dict[str, str] | None = None,
) -> dict[str, list[ClipInfo]]:
    raw_root, arch_root, _, _ = group_dirs(group_id)
    known_colors = {f["name"]: f["color"] for f in cfg.get("friends", [])}
    if color_overrides:
        known_colors.update(color_overrides)

    by_win: dict[str, dict[str, Path]] = {}

    arch_day = arch_root / date_str
    if arch_day.exists():
        for f in sorted(arch_day.glob("*.mp4")):
            m = re.match(r"^(midday|afternoon|evening)_(.+)$", f.stem)
            if m:
                by_win.setdefault(m.group(1), {})[m.group(2)] = f

    raw_day = raw_root / date_str
    if raw_day.exists():
        for win_id in WINDOW_ORDER:
            win_dir = raw_day / win_id
            if not win_dir.exists():
                continue
            for f in sorted(win_dir.iterdir()):
                if not f.name.startswith(".") and f.is_file() and f.suffix.lower() in (".mp4", ".webm", ".mov", ".m4v"):
                    by_win.setdefault(win_id, {})[f.stem] = f

    result: dict[str, list[ClipInfo]] = {}
    for win_id in WINDOW_ORDER:
        if win_id not in by_win:
            continue
        ordered: list[ClipInfo] = []
        for fname in sorted(by_win[win_id].keys()):
            col = pick_color_for_name(fname, known_colors)
            ordered.append(probe_clip(by_win[win_id][fname], fname, col, date_str, win_id))
        if ordered:
            result[win_id] = ordered
    return result


def render_daily_movie(
    date_str: str,
    clean_raw: bool = False,
    group_id: str | None = None,
    group_name: str = "Setlog",
    color_overrides: dict[str, str] | None = None,
) -> Path:
    cfg = load_config()
    by_win = collect_day_clips(date_str, cfg, group_id=group_id, color_overrides=color_overrides)
    if not by_win:
        raise RuntimeError(f"Für den {date_str} liegen noch keine Clips vor.")

    _, _, daily_dir, _ = group_dirs(group_id)
    width = int(cfg["video"]["width"])
    height = int(cfg["video"]["height"])
    fps = int(cfg["video"]["fps"])
    clip_dur = float(cfg["clip_duration_seconds"])

    seen_names: list[str] = []
    color_lookup: dict[str, str] = {}
    total_clips = 0
    for clips in by_win.values():
        total_clips += len(clips)
        for c in clips:
            color_lookup[c.friend] = c.color
            if c.friend not in seen_names:
                seen_names.append(c.friend)

    friends_present = [(n, color_lookup[n]) for n in seen_names]
    clip_word = "Clip" if total_clips == 1 else "Clips"

    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        segments: list[Path] = []

        intro_mp4 = tmp_dir / "00_intro.mp4"
        pretty_date = dt.datetime.strptime(date_str, "%Y-%m-%d").strftime("%d.%m.%Y")
        render_title_card_segment(
            intro_mp4,
            tag_label=group_name,
            title=pretty_date,
            subtitle=f"{len(by_win)} Zeitfenster  ·  {total_clips} {clip_word}",
            friends_present=friends_present,
            duration=1.8,
            width=width,
            height=height,
            fps=fps,
        )
        segments.append(intro_mp4)

        for idx, win_id in enumerate(WINDOW_ORDER, start=1):
            if win_id not in by_win:
                continue
            clips = by_win[win_id]
            seg_mp4 = tmp_dir / f"{idx:02d}_{win_id}.mp4"
            header = f"{WINDOW_UPPER[win_id]}  ·  {len(clips)} DABEI"
            render_split_window_segment(
                clips=clips,
                out_mp4=seg_mp4,
                header_label=header,
                target_duration=clip_dur,
                start_offset=0.0,
                width=width,
                height=height,
                fps=fps,
            )
            segments.append(seg_mp4)

        out_mp4 = daily_dir / f"{date_str}.mp4"
        concat_segments(segments, out_mp4)

    archive_raw_clips_for_day(date_str, cfg, group_id=group_id, clean_raw=clean_raw)

    meta = {
        "group_name": group_name,
        "date": date_str,
        "windows_count": len(by_win),
        "clips_count": total_clips,
        "friends": seen_names,
        "rendered_at": dt.datetime.now().isoformat(timespec="seconds"),
    }
    out_mp4.with_suffix(".json").write_text(json.dumps(meta, indent=2, ensure_ascii=False), encoding="utf-8")
    if os.environ.get("SETLOG_QUIET_LOGS") != "1":
        print(f"[OK] Tagesfilm ({group_name}): {out_mp4} ({len(by_win)} Slots, {total_clips} {clip_word})")
    return out_mp4


def render_yearly_movie(
    year_str: str,
    group_id: str | None = None,
    group_name: str = "Setlog",
    color_overrides: dict[str, str] | None = None,
) -> Path:
    cfg = load_config()
    raw_root, arch_root, _, yearly_dir = group_dirs(group_id)

    all_days: set[str] = set()
    for root in (raw_root, arch_root):
        if root.exists():
            for d in root.iterdir():
                if d.is_dir() and d.name.startswith(f"{year_str}-") and re.fullmatch(r"\d{4}-\d{2}-\d{2}", d.name):
                    all_days.add(d.name)

    sorted_days = sorted(all_days)
    if not sorted_days:
        raise RuntimeError(f"Für {group_name} ({year_str}) wurden noch keine Tage gefunden.")

    width = int(cfg["video"]["width"])
    height = int(cfg["video"]["height"])
    fps = int(cfg["video"]["fps"])
    slice_dur = float(cfg["video"].get("yearly_slice_seconds", 2.0))

    chosen_moments: list[tuple[str, str, list[ClipInfo]]] = []
    seen_friends: list[str] = []
    color_lookup: dict[str, str] = {}

    for day in sorted_days:
        by_win = collect_day_clips(day, cfg, group_id=group_id, color_overrides=color_overrides)
        if not by_win:
            continue

        scored: list[tuple[float, str, list[ClipInfo]]] = []
        for win_id, clips in by_win.items():
            max_db = max((c.mean_volume_db for c in clips), default=-91.0)
            audio_bonus = max(0.0, min(40.0, max_db + 60.0))
            score = len(clips) * 18.0 + audio_bonus
            scored.append((score, win_id, clips))

        scored.sort(key=lambda x: x[0], reverse=True)
        _, best_win, best_clips = scored[0]
        chosen_moments.append((day, best_win, best_clips))
        for c in best_clips:
            color_lookup[c.friend] = c.color
            if c.friend not in seen_friends:
                seen_friends.append(c.friend)

    friends_present = [(n, color_lookup[n]) for n in seen_friends]

    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        segments: list[Path] = []

        intro_mp4 = tmp_dir / "000_intro.mp4"
        render_title_card_segment(
            intro_mp4,
            tag_label=group_name,
            title=f"RECAP {year_str}",
            subtitle=f"{len(sorted_days)} Tage  ·  Euer Jahr",
            friends_present=friends_present,
            duration=2.4,
            width=width,
            height=height,
            fps=fps,
        )
        segments.append(intro_mp4)

        months_de = ["JAN", "FEB", "MÄR", "APR", "MAI", "JUN", "JUL", "AUG", "SEP", "OKT", "NOV", "DEZ"]

        for idx, (day, win_id, clips) in enumerate(chosen_moments, start=1):
            seg_mp4 = tmp_dir / f"{idx:04d}_{day}_{win_id}.mp4"
            d_obj = dt.datetime.strptime(day, "%Y-%m-%d")
            header = f"{d_obj.day:02d}. {months_de[d_obj.month - 1]}  ·  {WINDOW_UPPER[win_id]}"
            render_split_window_segment(
                clips=clips,
                out_mp4=seg_mp4,
                header_label=header,
                target_duration=slice_dur,
                start_offset=0.8,
                width=width,
                height=height,
                fps=fps,
            )
            segments.append(seg_mp4)

        out_mp4 = yearly_dir / f"{year_str}.mp4"
        concat_segments(segments, out_mp4)

    meta = {
        "group_name": group_name,
        "year": year_str,
        "days_included": len(sorted_days),
        "moments_count": len(chosen_moments),
        "friends": seen_friends,
        "rendered_at": dt.datetime.now().isoformat(timespec="seconds"),
    }
    out_mp4.with_suffix(".json").write_text(json.dumps(meta, indent=2, ensure_ascii=False), encoding="utf-8")
    if os.environ.get("SETLOG_QUIET_LOGS") != "1":
        print(f"[OK] Jahresfilm ({group_name}): {out_mp4} ({len(sorted_days)} Tage)")
    return out_mp4


def main() -> None:
    parser = argparse.ArgumentParser(description="Setlog Mac-Schnitt-Engine (Multi-Gruppen)")
    sub = parser.add_subparsers(dest="mode", required=True)

    p_daily = sub.add_parser("daily", help="Schneidet den Tagesfilm")
    p_daily.add_argument("--date", default=dt.datetime.now().strftime("%Y-%m-%d"))
    p_daily.add_argument("--group-id", default=None)
    p_daily.add_argument("--group-name", default="Setlog")
    p_daily.add_argument("--clean-raw", action="store_true")

    p_yearly = sub.add_parser("yearly", help="Schneidet den Jahresfilm")
    p_yearly.add_argument("--year", default=dt.datetime.now().strftime("%Y"))
    p_yearly.add_argument("--group-id", default=None)
    p_yearly.add_argument("--group-name", default="Setlog")

    args = parser.parse_args()
    if args.mode == "daily":
        render_daily_movie(args.date, clean_raw=args.clean_raw, group_id=args.group_id, group_name=args.group_name)
    elif args.mode == "yearly":
        render_yearly_movie(args.year, group_id=args.group_id, group_name=args.group_name)


if __name__ == "__main__":
    main()
