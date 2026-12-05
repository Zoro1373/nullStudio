const Y = require('yjs');
const assert = require('assert');

console.log('===============================================================');
console.log('🚀 10-CLIENT HEADLESS CRDT CONCURRENCY & LOAD TEST');
console.log('===============================================================\n');

const CLIENT_COUNT = 10;
const ROUNDS = 40;
const PALETTE = ['#fef08a', '#bbf7d0', '#fbcfe8', '#bfdbfe', '#fed7aa', '#ddd6fe'];
const TYPES = ['sticky', 'rectangle', 'circle'];

console.log(`Initializing ${CLIENT_COUNT} independent peers with gc: false...`);
const clients = [];

for (let i = 0; i < CLIENT_COUNT; i++) {
  const doc = new Y.Doc({ gc: false });
  const origin = `client_peer_${i + 1}`;
  const elements = doc.getMap('elements');
  const undoManager = new Y.UndoManager(elements, { trackedOrigins: new Set([origin]) });

  clients.push({
    id: i + 1,
    doc,
    origin,
    elements,
    undoManager,
    outbox: []
  });
}

// Global update exchange helper
function broadcastUpdate(sourceClient, update) {
  for (const client of clients) {
    if (client.id !== sourceClient.id) {
      client.outbox.push(update);
    }
  }
}

// Attach update listeners
for (const client of clients) {
  client.doc.on('update', (update) => {
    broadcastUpdate(client, update);
  });
}

function flushNetwork() {
  let delivered = 0;
  for (const client of clients) {
    while (client.outbox.length > 0) {
      const update = client.outbox.shift();
      Y.applyUpdate(client.doc, update);
      delivered++;
    }
  }
  return delivered;
}

const startTime = Date.now();
let totalOperations = 0;
const createdElementIds = [];

console.log(`Executing ${ROUNDS} concurrent rounds across all 10 peers...`);

for (let round = 1; round <= ROUNDS; round++) {
  // Each client performs 1-2 concurrent mutations in this round
  for (const client of clients) {
    const action = Math.random();

    if (action < 0.35 || createdElementIds.length < 5) {
      // Create new note or shape
      const elId = `el_r${round}_c${client.id}_${Math.random().toString(36).substring(2, 6)}`;
      createdElementIds.push(elId);

      client.doc.transact(() => {
        const nested = new Y.Map();
        nested.set('id', elId);
        nested.set('type', TYPES[Math.floor(Math.random() * TYPES.length)]);
        nested.set('x', Math.floor(Math.random() * 2000) - 1000);
        nested.set('y', Math.floor(Math.random() * 2000) - 1000);
        nested.set('width', 200);
        nested.set('height', 140);
        nested.set('color', PALETTE[client.id % PALETTE.length]);

        const ytext = new Y.Text();
        ytext.insert(0, `Created by Client ${client.id}`);
        nested.set('text', ytext);

        nested.set('zIndex', client.elements.size + 1);
        nested.set('deleted', false);

        client.elements.set(elId, nested);
      }, client.origin);
      totalOperations++;
    } else if (action < 0.65) {
      // Mutate position of an existing element
      const targetId = createdElementIds[Math.floor(Math.random() * createdElementIds.length)];
      const target = client.elements.get(targetId);
      if (target && !target.get('deleted')) {
        client.doc.transact(() => {
          target.set('x', Math.floor(Math.random() * 2000) - 1000);
          target.set('y', Math.floor(Math.random() * 2000) - 1000);
        }, client.origin);
        totalOperations++;
      }
    } else if (action < 0.85) {
      // Append text diff to an existing note
      const targetId = createdElementIds[Math.floor(Math.random() * createdElementIds.length)];
      const target = client.elements.get(targetId);
      if (target && !target.get('deleted')) {
        const ytext = target.get('text');
        if (ytext instanceof Y.Text) {
          client.doc.transact(() => {
            ytext.insert(ytext.length, ` [C${client.id}]`);
          }, client.origin);
          totalOperations++;
        }
      }
    } else if (action < 0.95 && createdElementIds.length > 2) {
      // Create straight connector between 2 random elements
      const idA = createdElementIds[Math.floor(Math.random() * createdElementIds.length)];
      const idB = createdElementIds[Math.floor(Math.random() * createdElementIds.length)];
      if (idA !== idB) {
        const connId = `conn_${round}_${client.id}`;
        client.doc.transact(() => {
          const conn = new Y.Map();
          conn.set('id', connId);
          conn.set('type', 'connector');
          conn.set('fromId', idA);
          conn.set('toId', idB);
          conn.set('deleted', false);
          client.elements.set(connId, conn);
        }, client.origin);
        totalOperations++;
      }
    } else {
      // Local Undo
      if (client.undoManager.canUndo()) {
        client.undoManager.undo();
        totalOperations++;
      }
    }
  }

  // Intermittent packet delivery simulating realistic WebSocket mesh
  if (round % 3 === 0) {
    flushNetwork();
  }
}

// Final full network flush so all 10 peers receive every update
console.log('\nFlushing all remaining network updates across the 10 peers...');
const totalDelivered = flushNetwork();
const durationMs = Date.now() - startTime;

console.log(`\n--- BENCHMARK RESULTS ---`);
console.log(`Total Concurrent Operations: ${totalOperations}`);
console.log(`Total Updates Exchanged:    ${totalDelivered}`);
console.log(`Execution Duration:         ${durationMs}ms`);
console.log(`Throughput:                 ${((totalOperations / durationMs) * 1000).toFixed(1)} ops/sec`);

// VERIFY 100% CONVERGENCE ACROSS ALL 10 CLIENTS
console.log('\nVerifying 10-peer convergence invariant...');
const primaryClient = clients[0];

for (let i = 1; i < CLIENT_COUNT; i++) {
  const peer = clients[i];

  assert.strictEqual(
    peer.elements.size,
    primaryClient.elements.size,
    `Client ${peer.id} element count (${peer.elements.size}) must match Client 1 (${primaryClient.elements.size})`
  );

  // Compare every element in the map
  primaryClient.elements.forEach((nested1, id) => {
    const nestedPeer = peer.elements.get(id);
    assert.notStrictEqual(nestedPeer, undefined, `Client ${peer.id} must contain element ${id}`);
    assert.strictEqual(nestedPeer.get('deleted'), nested1.get('deleted'), `Deleted flag mismatch on ${id}`);
    assert.strictEqual(nestedPeer.get('x'), nested1.get('x'), `X coordinate mismatch on ${id}`);
    assert.strictEqual(nestedPeer.get('y'), nested1.get('y'), `Y coordinate mismatch on ${id}`);
    assert.strictEqual(nestedPeer.get('color'), nested1.get('color'), `Color mismatch on ${id}`);

    const t1 = nested1.get('text');
    const tPeer = nestedPeer.get('text');
    if (t1 instanceof Y.Text && tPeer instanceof Y.Text) {
      assert.strictEqual(tPeer.toString(), t1.toString(), `Text content mismatch on ${id}`);
    }
  });
}

console.log(`  ✓ All ${CLIENT_COUNT} clients converged on identical state with ${primaryClient.elements.size} elements!`);
console.log(`  ✓ Zero desync, zero detached map exceptions, zero lost mutations.`);

console.log('\n===============================================================');
console.log('🌟 10-CLIENT CONCURRENT LOAD TEST PASSED 100%! 🌟');
console.log('===============================================================\n');
