// 记忆库：SQLite（node:sqlite 内置，不引第三方包）。
// 三层里这里只放「情节 + 条目」，工作记忆留在内存。

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS episode (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  persona_id TEXT NOT NULL DEFAULT 'xiaoman',
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  place TEXT,
  summary TEXT,
  turns INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS turn (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  episode_id INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  role TEXT NOT NULL,
  text TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS memory_item (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  persona_id TEXT NOT NULL DEFAULT 'xiaoman',
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  source_episode INTEGER,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  pinned INTEGER NOT NULL DEFAULT 0,
  confidence REAL NOT NULL DEFAULT 0.6
);
`;

const INDEXES = `
CREATE INDEX IF NOT EXISTS idx_turn_episode ON turn(episode_id, id);
CREATE INDEX IF NOT EXISTS idx_item_kind ON memory_item(kind);
CREATE INDEX IF NOT EXISTS idx_episode_persona ON episode(persona_id, id);
CREATE INDEX IF NOT EXISTS idx_item_persona ON memory_item(persona_id, created_at);
`;

export class Memory {
  constructor(file, { defaultPersonaId = 'xiaoman' } = {}) {
    this.file = file;
    this.defaultPersonaId = defaultPersonaId || 'xiaoman';
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec(SCHEMA);
    // 老库没有 persona_id：整库迁移到当前人设名下，之后新建的会话才按人设分开。
    this.#ensurePersonaColumn('episode');
    this.#ensurePersonaColumn('memory_item');
    this.db.exec(INDEXES);
    this.stmts = {
      startEpisode: this.db.prepare('INSERT INTO episode (persona_id, started_at, place) VALUES (?, ?, ?)'),
      endEpisode: this.db.prepare('UPDATE episode SET ended_at = ?, summary = ? WHERE id = ?'),
      addTurn: this.db.prepare('INSERT INTO turn (episode_id, ts, role, text) VALUES (?, ?, ?, ?)'),
      bumpTurns: this.db.prepare('UPDATE episode SET turns = turns + 1 WHERE id = ?'),
      recentTurns: this.db.prepare('SELECT role, text, ts FROM turn WHERE episode_id = ? ORDER BY id DESC LIMIT ?'),
      addItem: this.db.prepare(
        'INSERT INTO memory_item (persona_id, kind, text, source_episode, created_at, pinned, confidence) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ),
      touchItem: this.db.prepare('UPDATE memory_item SET last_used_at = ? WHERE id = ?'),
      listItems: this.db.prepare('SELECT id, kind, text, created_at, pinned, persona_id FROM memory_item WHERE persona_id = ? ORDER BY created_at DESC LIMIT ?'),
      hasItem: this.db.prepare('SELECT id FROM memory_item WHERE persona_id = ? AND TRIM(text) = ? LIMIT 1'),
      countItems: this.db.prepare('SELECT COUNT(*) AS n FROM memory_item WHERE persona_id = ?'),
      countEpisodes: this.db.prepare('SELECT COUNT(*) AS n FROM episode WHERE persona_id = ?'),
      lastEpisode: this.db.prepare('SELECT id, started_at, place, summary FROM episode WHERE persona_id = ? ORDER BY id DESC LIMIT 1'),
      recentEpisodes: this.db.prepare('SELECT id, persona_id, started_at, ended_at, place, summary, turns FROM episode WHERE persona_id = ? ORDER BY id DESC LIMIT ?'),
      recentItems: this.db.prepare('SELECT kind, text, created_at, pinned FROM memory_item WHERE persona_id = ? ORDER BY created_at DESC LIMIT ?'),
      personaOfEpisode: this.db.prepare('SELECT persona_id FROM episode WHERE id = ? LIMIT 1'),
      episodeById: this.db.prepare('SELECT id, persona_id, started_at, ended_at, place, summary, turns FROM episode WHERE id = ? LIMIT 1'),
    };
  }

  #ensurePersonaColumn(table) {
    const columns = this.db.prepare(`PRAGMA table_info(${table})`).all();
    if (!columns.some((column) => column.name === 'persona_id')) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN persona_id TEXT NOT NULL DEFAULT ''`);
    }
    this.db.prepare(`UPDATE ${table} SET persona_id = ? WHERE persona_id IS NULL OR persona_id = ''`).run(this.defaultPersonaId);
  }

  startEpisode(place = null, personaId = this.defaultPersonaId) {
    const now = Date.now();
    const info = this.stmts.startEpisode.run(personaId || this.defaultPersonaId, now, place);
    return Number(info.lastInsertRowid);
  }

  endEpisode(id, summary = null) {
    this.stmts.endEpisode.run(Date.now(), summary, id);
  }

  addTurn(episodeId, role, text) {
    const ts = Date.now();
    this.stmts.addTurn.run(episodeId, ts, role, text);
    this.stmts.bumpTurns.run(episodeId);
    return ts;
  }

  recentTurns(episodeId, limit = 8) {
    if (!episodeId) return [];
    return this.stmts.recentTurns.all(episodeId, limit).reverse();
  }

  addItem({ kind = 'fact', text, sourceEpisode = null, pinned = false, confidence = 0.6, personaId = this.defaultPersonaId }) {
    const info = this.stmts.addItem.run(
      personaId || this.defaultPersonaId,
      kind,
      text,
      sourceEpisode,
      Date.now(),
      pinned ? 1 : 0,
      confidence,
    );
    return Number(info.lastInsertRowid);
  }

  /** 已经记过同样的内容就不再写一遍。 */
  hasItem(text, personaId = this.defaultPersonaId) {
    const normalized = String(text ?? '').trim();
    if (!normalized) return true;
    return Boolean(this.stmts.hasItem.get(personaId || this.defaultPersonaId, normalized));
  }

  /**
   * 中文没有空格，先用 2 字滑窗当关键词，命中越多分越高；没有命中就退回最近条目。
   * 等条目多了再换向量检索，接口不用变。
   */
  search(query, limit = 4, personaId = this.defaultPersonaId) {
    const grams = keywordGrams(query);
    const rows = this.stmts.listItems.all(personaId || this.defaultPersonaId, 200);
    const scored = rows.map((row) => {
      let score = 0;
      for (const gram of grams) if (row.text.includes(gram)) score += 1;
      if (row.pinned) score += 2;
      const ageDays = (Date.now() - row.created_at) / 86_400_000;
      score -= Math.min(2, ageDays / 30); // 轻微时间衰减
      return { ...row, score };
    });
    scored.sort((a, b) => b.score - a.score);
    const picked = scored.filter((row) => row.score > 0).slice(0, limit);
    for (const row of picked) this.stmts.touchItem.run(Date.now(), row.id);
    return picked;
  }

  stats(personaId = this.defaultPersonaId) {
    const who = personaId || this.defaultPersonaId;
    return {
      personaId: who,
      items: this.stmts.countItems.get(who).n,
      episodes: this.stmts.countEpisodes.get(who).n,
      lastEpisode: this.stmts.lastEpisode.get(who) ?? null,
    };
  }

  recentEpisodes(limit = 5, personaId = this.defaultPersonaId) {
    return this.stmts.recentEpisodes.all(personaId || this.defaultPersonaId, limit).map((row) => ({
      id: row.id,
      personaId: row.persona_id,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      place: row.place,
      summary: row.summary,
      turns: row.turns,
    }));
  }

  recentItems(limit = 8, personaId = this.defaultPersonaId) {
    return this.stmts.recentItems.all(personaId || this.defaultPersonaId, limit).map((row) => ({
      kind: row.kind,
      text: row.text,
      createdAt: row.created_at,
      pinned: Boolean(row.pinned),
    }));
  }

  personaOfEpisode(episodeId) {
    if (!episodeId) return null;
    return this.stmts.personaOfEpisode.get(episodeId)?.persona_id ?? null;
  }

  getEpisode(episodeId) {
    const row = this.stmts.episodeById.get(episodeId);
    if (!row) return null;
    return {
      id: row.id,
      personaId: row.persona_id,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      place: row.place,
      summary: row.summary,
      turns: row.turns,
    };
  }

  /**
   * 把 from 人设的记忆合并到 to 人设。
   * keepSource=true 时复制（源保留）；默认移动（源清空）。重复条目只保留一条。
   */
  mergeMemories(fromPersonaId, toPersonaId, { keepSource = false } = {}) {
    const from = String(fromPersonaId ?? '').trim();
    const to = String(toPersonaId ?? '').trim();
    if (!from || !to) throw new Error('合并记忆需要来源和目标人设');
    if (from === to) throw new Error('来源和目标不能是同一个人设');

    const db = this.db;
    db.exec('BEGIN IMMEDIATE');
    try {
      const targetTexts = new Map();
      for (const row of db.prepare('SELECT id, text, pinned, confidence FROM memory_item WHERE persona_id = ?').all(to)) {
        targetTexts.set(row.text.trim(), row);
      }
      const mergeDuplicate = db.prepare(
        'UPDATE memory_item SET pinned = MAX(pinned, ?), confidence = MAX(confidence, ?) WHERE id = ?',
      );
      const deleteItem = db.prepare('DELETE FROM memory_item WHERE id = ?');
      const insertItem = db.prepare(
        'INSERT INTO memory_item (persona_id, kind, text, source_episode, created_at, last_used_at, pinned, confidence) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      );

      const episodeMap = new Map();
      let episodes = 0;
      let turns = 0;
      let items = 0;
      let skipped = 0;

      if (keepSource) {
        const insertEpisode = db.prepare(
          'INSERT INTO episode (persona_id, started_at, ended_at, place, summary, turns) VALUES (?, ?, ?, ?, ?, ?)',
        );
        const selectTurns = db.prepare('SELECT ts, role, text FROM turn WHERE episode_id = ? ORDER BY id');
        const insertTurn = db.prepare('INSERT INTO turn (episode_id, ts, role, text) VALUES (?, ?, ?, ?)');
        for (const episode of db.prepare('SELECT * FROM episode WHERE persona_id = ? ORDER BY id').all(from)) {
          const info = insertEpisode.run(
            to, episode.started_at, episode.ended_at, episode.place, episode.summary, episode.turns,
          );
          const newEpisodeId = Number(info.lastInsertRowid);
          episodeMap.set(episode.id, newEpisodeId);
          episodes += 1;
          for (const turn of selectTurns.all(episode.id)) {
            insertTurn.run(newEpisodeId, turn.ts, turn.role, turn.text);
            turns += 1;
          }
        }
        for (const item of db.prepare('SELECT * FROM memory_item WHERE persona_id = ? ORDER BY id').all(from)) {
          const key = item.text.trim();
          const existing = targetTexts.get(key);
          if (existing) {
            mergeDuplicate.run(item.pinned, item.confidence, existing.id);
            skipped += 1;
            continue;
          }
          const newSource = item.source_episode == null ? null : (episodeMap.get(item.source_episode) ?? null);
          const info = insertItem.run(
            to, item.kind, item.text, newSource, item.created_at, item.last_used_at, item.pinned, item.confidence,
          );
          targetTexts.set(key, { id: Number(info.lastInsertRowid), text: item.text, pinned: item.pinned, confidence: item.confidence });
          items += 1;
        }
      } else {
        const moveItem = db.prepare('UPDATE memory_item SET persona_id = ? WHERE id = ?');
        for (const item of db.prepare('SELECT * FROM memory_item WHERE persona_id = ? ORDER BY id').all(from)) {
          const key = item.text.trim();
          const existing = targetTexts.get(key);
          if (existing) {
            mergeDuplicate.run(item.pinned, item.confidence, existing.id);
            deleteItem.run(item.id);
            skipped += 1;
            continue;
          }
          moveItem.run(to, item.id);
          targetTexts.set(key, item);
          items += 1;
        }
        const info = db.prepare('UPDATE episode SET persona_id = ? WHERE persona_id = ?').run(to, from);
        episodes = Number(info.changes);
      }

      db.exec('COMMIT');
      return { ok: true, from, to, keepSource, episodes, turns, items, skipped };
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {}
      throw err;
    }
  }

  close() {
    try {
      this.db.close();
    } catch {}
  }
}

const PUNCT = /[\s，。！？、,.!?;；:："'“”‘’（）()【】\[\]…—\-]/;

export function keywordGrams(text) {
  const clean = String(text ?? '').replace(PUNCT, '');
  const out = new Set();
  for (let i = 0; i < clean.length - 1; i++) out.add(clean.slice(i, i + 2));
  return [...out].slice(0, 24);
}
