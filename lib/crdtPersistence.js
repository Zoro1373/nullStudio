const fs = require('fs');
const Y = require('yjs');

/**
 * Creates the non-blocking journal + compacted snapshot persistence adapter for `y-websocket`.
 * @param {object} deps
 * @param {(roomId: string) => { snapshotPath: string, journalPath: string, tmpSnapPath: string } | null} deps.resolveBackupPaths
 * @param {(roomId: unknown) => boolean} deps.isValidRoomId
 * @param {Set<string>} deps.deletedRooms
 * @returns {{ bindState: (docName: string, ydoc: any) => Promise<void>, writeState: (docName: string, ydoc: any) => Promise<void> }}
 */
function createCrdtPersistence({ resolveBackupPaths, isValidRoomId, deletedRooms }) {
  return {
    bindState: async (docName, ydoc) => {
      if (!isValidRoomId(docName) || deletedRooms.has(docName) || ydoc._deleted) return;
      const paths = resolveBackupPaths(docName);
      if (!paths) return;
      const { snapshotPath, journalPath } = paths;

      // 1. Restore from latest snapshot if exists
      if (fs.existsSync(snapshotPath)) {
        try {
          const snapshotBytes = await fs.promises.readFile(snapshotPath);
          Y.applyUpdate(ydoc, snapshotBytes);
        } catch (err) {
          console.error(`Failed to load snapshot for ${docName}:`, err);
        }
      }

      // 2. Replay incremental journal updates if any
      if (fs.existsSync(journalPath)) {
        try {
          const journalBytes = await fs.promises.readFile(journalPath);
          let offset = 0;
          while (offset < journalBytes.length) {
            if (offset + 4 > journalBytes.length) break;
            const len = journalBytes.readUInt32BE(offset);
            offset += 4;
            if (offset + len > journalBytes.length) break;
            const chunk = journalBytes.subarray(offset, offset + len);
            offset += len;
            Y.applyUpdate(ydoc, chunk);
          }
        } catch (err) {
          console.error(`Failed to replay journal for ${docName}:`, err);
        }
      }

      // 3. Batch incoming updates and flush asynchronously so disk I/O never blocks WebSocket broadcast loop
      let pendingBuffers = [];
      let pendingUpdateCount = 0;
      let totalUpdatesSinceCompact = 0;
      let flushTimer = null;
      let isFlushing = false;

      const flushJournal = async () => {
        flushTimer = null;
        if (ydoc._deleted || deletedRooms.has(docName)) {
          pendingBuffers = [];
          pendingUpdateCount = 0;
          return;
        }
        if (isFlushing || pendingBuffers.length === 0) return;
        isFlushing = true;
        const batch = Buffer.concat(pendingBuffers);
        pendingBuffers = [];
        const countBatch = pendingUpdateCount;
        pendingUpdateCount = 0;

        try {
          await fs.promises.appendFile(journalPath, batch);
          totalUpdatesSinceCompact += countBatch;

          if (totalUpdatesSinceCompact >= 500 && !ydoc._deleted && !deletedRooms.has(docName)) {
            totalUpdatesSinceCompact = 0;
            const fullSnapshot = Y.encodeStateAsUpdate(ydoc);
            const tmpSnap = snapshotPath + '.tmp';
            await fs.promises.writeFile(tmpSnap, Buffer.from(fullSnapshot));
            await fs.promises.rename(tmpSnap, snapshotPath);
            await fs.promises.unlink(journalPath).catch(() => {});
          }
        } catch (e) {
          console.error(`Failed to flush journal for ${docName}:`, e);
        } finally {
          isFlushing = false;
          if (pendingBuffers.length > 0 && !flushTimer && !ydoc._deleted && !deletedRooms.has(docName)) {
            flushTimer = setTimeout(flushJournal, 100);
          }
        }
      };

      ydoc._flushPersistence = flushJournal;
      ydoc._cancelPersistence = () => {
        if (flushTimer) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
        pendingBuffers = [];
        pendingUpdateCount = 0;
      };

      ydoc.on('update', (update) => {
        if (ydoc._deleted || deletedRooms.has(docName)) return;
        const header = Buffer.allocUnsafe(4);
        header.writeUInt32BE(update.length, 0);
        pendingBuffers.push(header, Buffer.from(update));
        pendingUpdateCount++;

        if (!flushTimer) {
          flushTimer = setTimeout(flushJournal, 100);
        }
      });
    },

    writeState: async (docName, ydoc) => {
      if (!isValidRoomId(docName) || ydoc._deleted || deletedRooms.has(docName)) return;
      const paths = resolveBackupPaths(docName);
      if (!paths) return;
      const { snapshotPath, journalPath } = paths;
      try {
        if (typeof ydoc._flushPersistence === 'function') {
          await ydoc._flushPersistence();
        }
        if (ydoc._deleted || deletedRooms.has(docName)) return;
        const fullSnapshot = Y.encodeStateAsUpdate(ydoc);
        const tmpSnap = snapshotPath + '.tmp';
        await fs.promises.writeFile(tmpSnap, Buffer.from(fullSnapshot));
        await fs.promises.rename(tmpSnap, snapshotPath);
        await fs.promises.unlink(journalPath).catch(() => {});
      } catch (e) {
        console.error(`Failed to write state snapshot for ${docName}:`, e);
      }
    }
  };
}

module.exports = {
  createCrdtPersistence
};
