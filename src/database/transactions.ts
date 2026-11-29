import { ClientSession, Connection } from 'mongoose';

type MongoMode = 'auto' | 'standalone' | 'replica';

const topologyCache = new WeakMap<Connection, Promise<boolean>>();
const warnedConnections = new WeakSet<Connection>();

async function supportsTransactions(connection: Connection): Promise<boolean> {
  let pending = topologyCache.get(connection);
  if (!pending) {
    pending = (async () => {
      const db = connection.db;
      if (!db) throw new Error('MongoDB is not connected.');
      const hello = await db.admin().command({ hello: 1 });
      return typeof hello.setName === 'string' || hello.msg === 'isdbgrid';
    })();
    topologyCache.set(connection, pending);
    void pending.catch(() => topologyCache.delete(connection));
  }
  return pending;
}

/**
 * Uses a MongoDB transaction on replica-set or mongos topologies.
 * On standalone MongoDB it runs the same workflow sequentially without a
 * session. This avoids unsupported-transaction errors, but sequential writes
 * do not have multi-document atomicity.
 */
export async function runWithOptionalTransaction<T>(
  connection: Connection,
  work: (session?: ClientSession) => Promise<T>,
): Promise<T> {
  const rawMode = (process.env.MONGODB_MODE ?? 'auto').trim().toLowerCase();
  if (!['auto', 'standalone', 'replica'].includes(rawMode)) {
    throw new Error('MONGODB_MODE must be auto, standalone, or replica.');
  }
  const mode = rawMode as MongoMode;
  const supported = mode === 'standalone' ? false : await supportsTransactions(connection);

  if (mode === 'replica' && !supported) {
    throw new Error('MONGODB_MODE=replica requires a MongoDB replica set or mongos connection.');
  }

  if (!supported) {
    if (!warnedConnections.has(connection)) {
      console.warn('[mongodb] Standalone topology detected: multi-document workflows will run sequentially without transaction atomicity.');
      warnedConnections.add(connection);
    }
    return work(undefined);
  }

  const session = await connection.startSession();
  try {
    let result!: T;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}
