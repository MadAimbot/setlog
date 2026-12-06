#!/usr/bin/env python3
"""
Setlog Cloud-Vollautomatik (läuft 100 % kostenlos auf GitHub Actions & optional auf dem Mac)
- Schneidet SOFORT, wenn in einem Raum ALLE Mitglieder gepostet haben ODER ein Fenster (15/19/23 Uhr) abgelaufen ist.
- Der neueste Tagesfilm bleibt sichtbar, bis der nächste fertig geschnitten ist.
- Speichert pro Tag ein kompaktes ~350-KB-Highlight in Supabase (für den automatischen Jahresfilm am 31.12.).
- Löscht die großen Rohclips automatisch nach dem Abend-Schnitt, damit das 1-GB-Gratislimit nie voll wird.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import ssl
import tempfile
import urllib.parse
import urllib.request
from pathlib import Path
from zoneinfo import ZoneInfo

from stitcher import (
    CONFIG_PATH,
    RAW_DIR,
    WINDOW_UPPER,
    collect_day_clips,
    concat_segments,
    render_daily_movie,
    render_split_window_segment,
    render_title_card_segment,
)

BERLIN = ZoneInfo("Europe/Berlin")
WINDOW_END_HOUR = {"midday": 15, "afternoon": 19, "evening": 23}
QUIET = os.environ.get("SETLOG_QUIET_LOGS") == "1"


def log(msg: str) -> None:
    if not QUIET:
        print(msg)


def sb_call(url: str, anon_key: str, method: str = "GET", data: bytes | None = None, headers: dict | None = None) -> bytes:
    h = {
        "apikey": anon_key,
        "Authorization": f"Bearer {anon_key}",
    }
    if headers:
        h.update(headers)
    req = urllib.request.Request(url, data=data, headers=h, method=method)
    cafile = "/etc/ssl/cert.pem" if Path("/etc/ssl/cert.pem").exists() else None
    ctx = ssl.create_default_context(cafile=cafile)
    with urllib.request.urlopen(req, timeout=120, context=ctx) as resp:
        return resp.read()


def sb_rpc(base_url: str, anon_key: str, fn_name: str, payload: dict):
    raw = sb_call(
        f"{base_url}/rest/v1/rpc/{fn_name}",
        anon_key,
        method="POST",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    return json.loads(raw.decode("utf-8")) if raw else None


def load_credentials() -> tuple[str, str, str, str]:
    base_url = os.environ.get("SETLOG_SUPABASE_URL", "").strip().rstrip("/")
    anon_key = os.environ.get("SETLOG_SUPABASE_ANON_KEY", "").strip()
    sync_secret = os.environ.get("SETLOG_SYNC_SECRET", "").strip()
    bucket = os.environ.get("SETLOG_BUCKET", "setlog").strip()

    if (not base_url or not anon_key or not sync_secret) and CONFIG_PATH.exists():
        cfg = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        sb = cfg.get("supabase", {})
        base_url = base_url or sb.get("url", "").rstrip("/")
        anon_key = anon_key or sb.get("anon_key", "").strip()
        sync_secret = sync_secret or sb.get("sync_secret", "").strip()
        bucket = sb.get("bucket", bucket)

    if not base_url or not anon_key or not sync_secret:
        raise RuntimeError("Fehlende Supabase-Konfiguration (SETLOG_SYNC_SECRET).")
    return base_url, anon_key, sync_secret, bucket


def publish_movie_file(
    base_url: str,
    anon_key: str,
    sync_secret: str,
    bucket: str,
    group_id: str,
    kind: str,
    target_key: str,
    mp4_path: Path,
    meta: dict,
) -> None:
    remote_path = sb_rpc(
        base_url,
        anon_key,
        "admin_prepare_movie_v2",
        {
            "p_sync_secret": sync_secret,
            "p_group_id": group_id,
            "p_kind": kind,
            "p_target_key": target_key,
        },
    )

    sb_call(
        f"{base_url}/storage/v1/object/{bucket}/{urllib.parse.quote(remote_path)}",
        anon_key,
        method="POST",
        data=mp4_path.read_bytes(),
        headers={"Content-Type": "video/mp4", "x-upsert": "true"},
    )

    public_url = f"{base_url}/storage/v1/object/public/{bucket}/{remote_path}?v={int(mp4_path.stat().st_mtime)}"
    size_mb = round(mp4_path.stat().st_size / (1024 * 1024), 2)

    sb_rpc(
        base_url,
        anon_key,
        "admin_finalize_movie_v2",
        {
            "p_sync_secret": sync_secret,
            "p_group_id": group_id,
            "p_kind": kind,
            "p_target_key": target_key,
            "p_public_url": public_url,
            "p_size_mb": size_mb,
            "p_meta": meta,
        },
    )
    log(f"  ↑ {kind.upper()}-Film online ({meta.get('group_name', group_id)} · {target_key}): {size_mb} MB")


def upload_daily_highlight(
    base_url: str,
    anon_key: str,
    sync_secret: str,
    bucket: str,
    group_id: str,
    day: str,
    color_overrides: dict[str, str],
) -> None:
    """Rendert den besten 2-Sekunden-Moment des Tages (~350 KB) für den Cloud-Jahresfilm."""
    cfg = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    by_win = collect_day_clips(day, cfg, group_id=group_id, color_overrides=color_overrides)
    if not by_win:
        return

    scored = []
    for win_id, clips in by_win.items():
        max_db = max((c.mean_volume_db for c in clips), default=-91.0)
        score = len(clips) * 18.0 + max(0.0, min(40.0, max_db + 60.0))
        scored.append((score, win_id, clips))
    scored.sort(key=lambda x: x[0], reverse=True)
    _, best_win, best_clips = scored[0]

    months_de = ["JAN", "FEB", "MÄR", "APR", "MAI", "JUN", "JUL", "AUG", "SEP", "OKT", "NOV", "DEZ"]
    d_obj = dt.datetime.strptime(day, "%Y-%m-%d")
    header = f"{d_obj.day:02d}. {months_de[d_obj.month - 1]}  ·  {WINDOW_UPPER[best_win]}"

    with tempfile.TemporaryDirectory() as tmp:
        hl_mp4 = Path(tmp) / f"hl_{day}.mp4"
        render_split_window_segment(
            clips=best_clips,
            out_mp4=hl_mp4,
            header_label=header,
            target_duration=2.0,
            start_offset=0.8,
            width=720,
            height=1280,
            fps=30,
        )
        remote_hl = sb_rpc(
            base_url,
            anon_key,
            "admin_prepare_highlight",
            {"p_sync_secret": sync_secret, "p_group_id": group_id, "p_day": day},
        )
        sb_call(
            f"{base_url}/storage/v1/object/{bucket}/{urllib.parse.quote(remote_hl)}",
            anon_key,
            method="POST",
            data=hl_mp4.read_bytes(),
            headers={"Content-Type": "video/mp4", "x-upsert": "true"},
        )
        sb_rpc(
            base_url,
            anon_key,
            "admin_finalize_highlight",
            {"p_sync_secret": sync_secret, "p_group_id": group_id, "p_day": day},
        )
        log(f"  ★ Jahres-Highlight gesichert ({day}, {round(hl_mp4.stat().st_size / 1024)} KB)")


def run_daily_auto_cut(force: bool = False) -> None:
    base_url, anon_key, sync_secret, bucket = load_credentials()
    now_berlin = dt.datetime.now(BERLIN)
    today_str = now_berlin.strftime("%Y-%m-%d")
    cur_hour = now_berlin.hour

    pending = sb_rpc(base_url, anon_key, "admin_get_pending_clips_v2", {"p_sync_secret": sync_secret}) or []
    log(f"[Auto-Cut {now_berlin.strftime('%H:%M')} Berlin] {len(pending)} unarchivierte Clips gefunden.")
    if not pending:
        return

    grouped: dict[tuple[str, str, str], list[dict]] = {}
    for row in pending:
        key = (row["group_id"], row.get("group_name") or "Setlog", row["day"])
        grouped.setdefault(key, []).append(row)

    for (gid, gname, day), rows in grouped.items():
        member_count = max(1, int(rows[0].get("member_count") or 1))
        last_rendered_clips = int(rows[0].get("last_rendered_clips") or 0)
        has_new_clips = len(rows) > last_rendered_clips

        by_win_counts: dict[str, int] = {}
        for r in rows:
            by_win_counts[r["window_id"]] = by_win_counts.get(r["window_id"], 0) + 1

        # Individuelle Zeiten dieses Raums aus Supabase übernehmen
        win_end_map = dict(WINDOW_END_HOUR)
        g_wins = rows[0].get("group_windows")
        if isinstance(g_wins, list):
            for w in g_wins:
                if isinstance(w, dict) and w.get("id") and w.get("end_hour") is not None:
                    win_end_map[w["id"]] = int(w["end_hour"])
        evening_end = win_end_map.get("evening", 23)

        # Trigger 1: ALLE Mitglieder eines Raums haben in einem Fenster gepostet!
        all_uploaded_in_any_window = any(cnt >= member_count for cnt in by_win_counts.values())
        # Trigger 2: Ein Fenster mit Clips ist abgelaufen oder Tag liegt in der Vergangenheit!
        any_window_closed = (day < today_str) or any(cur_hour >= win_end_map.get(w, 23) for w in by_win_counts)

        # Wann ist der Tag komplett abgeschlossen (Rohclips können aus Supabase gelöscht werden)?
        day_is_complete = (
            day < today_str
            or cur_hour >= evening_end
            or by_win_counts.get("evening", 0) >= member_count
        )

        if not force and not (has_new_clips and (all_uploaded_in_any_window or any_window_closed)):
            if not (day_is_complete and not has_new_clips):
                log(f"  · [{gname} {day}] Warte noch ({len(rows)} Clips, {member_count} Mitglieder).")
                continue

        log(f"  ▶ [{gname} {day}] Starte Schnitt ({len(rows)} Clips, all_done={all_uploaded_in_any_window}, closed={any_window_closed})")
        colors: dict[str, str] = {}
        for row in rows:
            sp = row["storage_path"]
            ext = Path(sp).suffix or ".mp4"
            safe_friend = "".join(ch for ch in row["friend"] if ch.isalnum() or ch in ("-", "_")) or "Friend"
            local_file = RAW_DIR / gid / day / row["window_id"] / f"{safe_friend}{ext}"
            local_file.parent.mkdir(parents=True, exist_ok=True)
            dl_url = f"{base_url}/storage/v1/object/public/{bucket}/{urllib.parse.quote(sp)}"
            local_file.write_bytes(sb_call(dl_url, anon_key))
            colors[safe_friend] = row.get("friend_color") or "#FB923C"

        if has_new_clips or force:
            out_mp4 = render_daily_movie(
                day,
                clean_raw=False,
                group_id=gid,
                group_name=gname,
                color_overrides=colors,
            )
            meta = json.loads(out_mp4.with_suffix(".json").read_text(encoding="utf-8"))
            publish_movie_file(base_url, anon_key, sync_secret, bucket, gid, "daily", day, out_mp4, meta)
            upload_daily_highlight(base_url, anon_key, sync_secret, bucket, gid, day, colors)

        # Rohclips aus Supabase löschen, sobald der Tag komplett fertig ist (Abends fertig oder nach 23 Uhr)
        if day_is_complete:
            for row in rows:
                cid = row["id"]
                sp = row["storage_path"]
                sb_rpc(base_url, anon_key, "admin_prepare_cleanup", {"p_sync_secret": sync_secret, "p_clip_id": cid})
                try:
                    sb_call(
                        f"{base_url}/storage/v1/object/{bucket}/{urllib.parse.quote(sp)}",
                        anon_key,
                        method="DELETE",
                    )
                except Exception:
                    log("    [Hinweis Cleanup]")
                sb_rpc(base_url, anon_key, "admin_finish_cleanup", {"p_sync_secret": sync_secret, "p_clip_id": cid})
            log(f"  ✓ [{gname} {day}] {len(rows)} Rohclips aus Supabase aufgeräumt.")


def run_yearly_cloud_cut(year_str: str) -> None:
    base_url, anon_key, sync_secret, bucket = load_credentials()
    highlights = sb_rpc(base_url, anon_key, "admin_list_highlights", {"p_sync_secret": sync_secret, "p_year": year_str}) or []
    log(f"[Yearly Recap {year_str}] {len(highlights)} Tages-Highlights in Supabase gefunden.")
    if not highlights:
        return

    by_group: dict[tuple[str, str], list[dict]] = {}
    for h in highlights:
        by_group.setdefault((h["group_id"], h.get("group_name") or "Setlog"), []).append(h)

    for (gid, gname), items in by_group.items():
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            segments: list[Path] = []
            intro = tmp_dir / "000_intro.mp4"
            render_title_card_segment(
                intro,
                tag_label=gname,
                title=f"RECAP {year_str}",
                subtitle=f"{len(items)} Tage  ·  Euer Jahr",
                friends_present=[],
                duration=2.4,
                width=720,
                height=1280,
                fps=30,
            )
            segments.append(intro)

            for idx, item in enumerate(items, start=1):
                seg = tmp_dir / f"{idx:04d}_{item['day']}.mp4"
                dl_url = f"{base_url}/storage/v1/object/public/{bucket}/{urllib.parse.quote(item['storage_path'])}"
                seg.write_bytes(sb_call(dl_url, anon_key))
                segments.append(seg)

            out_mp4 = tmp_dir / f"{year_str}.mp4"
            concat_segments(segments, out_mp4)
            meta = {
                "group_name": gname,
                "year": year_str,
                "days_included": len(items),
                "rendered_at": dt.datetime.now(BERLIN).isoformat(timespec="seconds"),
            }
            publish_movie_file(base_url, anon_key, sync_secret, bucket, gid, "yearly", year_str, out_mp4, meta)


def main() -> None:
    parser = argparse.ArgumentParser(description="Setlog Cloud Auto-Cut Worker")
    parser.add_argument("--force", action="store_true", help="Sofort schneiden, auch wenn noch nicht alle fertig sind")
    parser.add_argument("--yearly", action="store_true", help="Jahresfilm für alle Räume bauen")
    parser.add_argument("--year", default=dt.datetime.now(BERLIN).strftime("%Y"))
    args = parser.parse_args()

    run_daily_auto_cut(force=args.force)
    if args.yearly:
        run_yearly_cloud_cut(args.year)
    if QUIET:
        print("Setlog Auto-Cut: Prüfung abgeschlossen.")


if __name__ == "__main__":
    main()
