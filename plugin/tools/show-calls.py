#!/usr/bin/env python3
"""查看「她的眼睛」每次通话的文本记录。

数据来自插件数据目录下的 memory.db：
  episode = 一次手机连接（一通电话）
  turn    = 这一通电话里的逐条对话（role=me / her）

用法：
  python show-calls.py                 # 列出最近的通话
  python show-calls.py 53              # 看第 53 通电话的逐条对话
  python show-calls.py --db <path>     # 数据目录改过时指定 memory.db
"""

from __future__ import annotations

import argparse
import os
import sqlite3
import sys
from datetime import datetime
from pathlib import Path

DEFAULT_DB = (
    Path(os.environ.get("DSH_HOME", Path.home() / ".dsh"))
    / "companion-eyes"
    / "data"
    / "memory.db"
)


def fmt_time(ms: int | None) -> str:
    if not ms:
        return "-"
    return datetime.fromtimestamp(ms / 1000).strftime("%Y-%m-%d %H:%M:%S")


def main() -> int:
    parser = argparse.ArgumentParser(description="查看她的眼睛通话记录")
    parser.add_argument("episode", nargs="?", type=int, help="episode id；不填则列出最近通话")
    parser.add_argument("--db", default=str(DEFAULT_DB), help=f"memory.db 路径（默认 {DEFAULT_DB}）")
    parser.add_argument("--limit", type=int, default=20, help="列表显示多少条（默认 20）")
    args = parser.parse_args()

    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

    db_path = Path(args.db)
    if not db_path.exists():
        print(f"找不到 {db_path}", file=sys.stderr)
        print("如果改过数据目录，用 --db <数据目录>\\memory.db 指定。", file=sys.stderr)
        return 1

    db = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    db.row_factory = sqlite3.Row

    if args.episode is None:
        rows = db.execute(
            "SELECT id, started_at, ended_at, summary, turns "
            "FROM episode ORDER BY id DESC LIMIT ?",
            (args.limit,),
        ).fetchall()
        if not rows:
            print("还没有通话记录。")
            return 0
        for row in rows:
            summary = row["summary"] or "（未提炼/未结束）"
            print(f"#{row['id']:>4}  {row['turns']:>2} 轮  {fmt_time(row['started_at'])}  {summary}")
        print("\n看某一通：python show-calls.py <编号>")
        return 0

    episode = db.execute(
        "SELECT id, started_at, ended_at, summary, turns FROM episode WHERE id = ?",
        (args.episode,),
    ).fetchone()
    if episode is None:
        print(f"没有 #{args.episode} 这通电话。", file=sys.stderr)
        return 1

    print(f"#{episode['id']}  {fmt_time(episode['started_at'])} → {fmt_time(episode['ended_at'])}")
    print(f"摘要：{episode['summary'] or '（未提炼）'}")
    print("-" * 60)
    turns = db.execute(
        "SELECT role, text FROM turn WHERE episode_id = ? ORDER BY id",
        (args.episode,),
    ).fetchall()
    if not turns:
        print("这通电话没有留下对话（可能连上后没说话）。")
        return 0
    for turn in turns:
        who = "我" if turn["role"] == "me" else "她"
        print(f"{who}：{turn['text']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
