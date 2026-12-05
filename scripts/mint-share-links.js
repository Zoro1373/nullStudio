#!/usr/bin/env node
/**
 * Mint signed share links for existing/legacy rooms in data/rooms.json.
 * Usage:
 *   npm run share:legacy
 *   node scripts/mint-share-links.js --role editor --ttl 24 --base-url http://localhost:3000
 *   node scripts/mint-share-links.js --room board-v1-ylt0oeb --role viewer --ttl 168
 */

const fs = require('fs');
const path = require('path');
const {
  loadDotEnvIfPresent,
  isWeakSecret,
  constantTimeEqualStrings,
  createShareToken,
  migrateLegacyRoomsStore
} = require('../lib/roomAuth');

const ROOT_DIR = path.resolve(__dirname, '..');
loadDotEnvIfPresent(ROOT_DIR);

function parseArgs(argv) {
  const opts = {
    role: 'editor',
    ttlHours: 24,
    room: '',
    baseUrl: process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || 3000}`,
    all: false,
    adminKey: process.env.ADMIN_KEY || ''
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--role' && argv[i + 1]) opts.role = argv[++i];
    else if (a === '--ttl' && argv[i + 1]) opts.ttlHours = Number(argv[++i]);
    else if (a === '--room' && argv[i + 1]) opts.room = argv[++i].trim();
    else if (a === '--base-url' && argv[i + 1]) opts.baseUrl = argv[++i].replace(/\/+$/, '');
    else if (a === '--all') opts.all = true;
    else if (a === '--admin-key' && argv[i + 1]) opts.adminKey = argv[++i];
    else if (a === '--help' || a === '-h') opts.help = true;
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('Usage: node scripts/mint-share-links.js [--room <id>] [--role editor|viewer] [--ttl <hours>] [--base-url <url>] [--all]');
    process.exit(0);
  }

  if (opts.role !== 'editor' && opts.role !== 'viewer') {
    console.error('Error: --role must be "editor" or "viewer".');
    process.exit(1);
  }

  const secret = typeof process.env.SESSION_SECRET === 'string' ? process.env.SESSION_SECRET.trim() : '';
  if (isWeakSecret(secret)) {
    console.error('Error: SESSION_SECRET must be set (>= 32 chars) in .env or environment so generated links match the running server.');
    process.exit(1);
  }

  const configuredAdmin = typeof process.env.ADMIN_KEY === 'string' ? process.env.ADMIN_KEY.trim() : '';
  if (configuredAdmin && !constantTimeEqualStrings(opts.adminKey || '', configuredAdmin)) {
    console.error('Error: Valid ADMIN_KEY environment variable or --admin-key is required.');
    process.exit(1);
  }

  const dataRoot = process.env.DATA_ROOT ? path.resolve(process.env.DATA_ROOT) : path.join(ROOT_DIR, 'data');
  const roomsFile = path.join(dataRoot, 'rooms.json');
  if (!fs.existsSync(roomsFile)) {
    console.log('No rooms.json found yet.');
    process.exit(0);
  }

  const migration = migrateLegacyRoomsStore(roomsFile);
  const rooms = migration.rooms;
  if (migration.migratedCount > 0) {
    console.log(`Backed up legacy rooms.json to ${path.basename(migration.backupPath)} and migrated ${migration.migratedCount} room(s) as ownerless.`);
  }

  const targets = Object.values(rooms).filter((r) => {
    if (!r || !r.id) return false;
    if (opts.room) return r.id === opts.room;
    if (opts.all) return true;
    return r.legacyUnowned || r.ownerId === null;
  });

  if (targets.length === 0) {
    console.log('No matching rooms found. Pass --all to mint links for owned rooms too.');
    process.exit(0);
  }

  const ttlSeconds = Math.max(60, Math.floor((opts.ttlHours || 24) * 3600));
  for (const room of targets) {
    const created = createShareToken({
      roomId: room.id,
      role: opts.role,
      secret,
      ttlSeconds
    });
    if (!room.shares || typeof room.shares !== 'object') room.shares = {};
    room.shares[created.jti] = {
      jti: created.jti,
      role: created.role,
      createdAt: created.createdAt,
      expiresAt: created.expiresAt,
      revoked: false
    };
    const url = `${opts.baseUrl}/?room=${encodeURIComponent(room.id)}&share=${encodeURIComponent(created.token)}`;
    console.log(`\nRoom: ${room.name} (${room.id}) [role=${created.role}, expires=${new Date(created.expiresAt).toISOString()}]`);
    console.log(`  ${url}`);
  }

  const tmpPath = `${roomsFile}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(rooms, null, 2), 'utf8');
  fs.renameSync(tmpPath, roomsFile);
}

main();
