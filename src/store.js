import fs from 'node:fs';
import path from 'node:path';

export class FriendsStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.ensureDir();
  }

  ensureDir() {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  readAll() {
    try {
      if (!fs.existsSync(this.filePath)) {
        return [];
      }
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  writeAll(friends) {
    this.ensureDir();
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(friends, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.filePath);
    return friends;
  }

  findByUsername(username) {
    const key = username.toLowerCase();
    return this.readAll().find((f) => f.username.toLowerCase() === key) || null;
  }

  upsert(profile) {
    const friends = this.readAll();
    const key = profile.username.toLowerCase();
    const idx = friends.findIndex((f) => f.username.toLowerCase() === key);
    const now = new Date().toISOString();

    if (idx !== -1) {
      const existing = friends[idx];
      const prevTotal = existing.stats?.total ?? profile.stats.total;
      const prevUnique = existing.stats?.unique ?? profile.stats.unique;
      const totalDelta = profile.stats.total - prevTotal;
      const uniqueDelta = profile.stats.unique - prevUnique;

      const history = Array.isArray(existing.history) ? [...existing.history] : [];
      const lastPoint = history[history.length - 1];
      if (!lastPoint || lastPoint.total !== profile.stats.total || lastPoint.unique !== profile.stats.unique) {
        history.push({
          at: now,
          total: profile.stats.total,
          unique: profile.stats.unique,
          badges: profile.stats.badges,
        });
      }

      const updated = {
        ...existing,
        ...profile,
        addedAt: existing.addedAt || now,
        updatedAt: now,
        lastDelta: {
          total: totalDelta > 0 ? totalDelta : (existing.lastDelta?.total || 0),
          unique: uniqueDelta > 0 ? uniqueDelta : (existing.lastDelta?.unique || 0),
          recordedAt: totalDelta > 0 || uniqueDelta > 0 ? now : (existing.lastDelta?.recordedAt || null),
        },
        history: history.slice(-30),
      };
      friends[idx] = updated;
      this.writeAll(friends);
      return updated;
    }

    const created = {
      ...profile,
      addedAt: now,
      updatedAt: now,
      lastDelta: { total: 0, unique: 0, recordedAt: null },
      history: [
        {
          at: now,
          total: profile.stats.total,
          unique: profile.stats.unique,
          badges: profile.stats.badges,
        },
      ],
    };
    friends.push(created);
    this.writeAll(friends);
    return created;
  }

  remove(username) {
    const key = username.toLowerCase();
    const friends = this.readAll();
    const next = friends.filter((f) => f.username.toLowerCase() !== key);
    const removed = next.length !== friends.length;
    if (removed) {
      this.writeAll(next);
    }
    return removed;
  }
}
