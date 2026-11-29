// The only way the API talks to the database.
//
// Every piece of work runs inside one transaction that first tells PostgreSQL who is asking:
//   select set_config('app.user_id', <user id>, true)
// The `true` makes the setting local to this transaction, so when the connection goes back to the
// pool nothing of this user remains. Row-level security in the database reads that setting.
// No other file may import 'pg' or call set_config (a test checks this).
import pg from 'pg';
import type { DbSettings } from './config.ts';
import { isUuid } from './ids.ts';

// Return SQL dates (type 1082) as plain 'YYYY-MM-DD' text. Turning them into JavaScript dates would
// attach a time zone and could shift a visit to the day before.
pg.types.setTypeParser(1082, (value: string) => value);

export interface Tx {
  query<R extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params?: unknown[]): Promise<pg.QueryResult<R>>;
}

export interface Db {
  withUser<T>(userId: string, work: (tx: Tx) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function createPool(settings: DbSettings, max = 10): pg.Pool {
  return new pg.Pool({ ...settings, max, application_name: 'practice-api' });
}

export function createDb(pool: pg.Pool): Db {
  return {
    async withUser<T>(userId: string, work: (tx: Tx) => Promise<T>): Promise<T> {
      if (!isUuid(userId)) throw new Error('withUser needs a valid user id');
      const client = await pool.connect();
      let open = true;
      let broken = false;
      const tx: Tx = {
        query(text, params) {
          if (!open) throw new Error('This transaction has already finished');
          return client.query(text, params);
        },
      };
      try {
        await client.query('begin');
        await client.query("select set_config('app.user_id', $1, true)", [userId]);
        const result = await work(tx);
        await client.query('commit');
        return result;
      } catch (err) {
        try {
          await client.query('rollback');
        } catch {
          broken = true; // do not reuse a connection in an unknown state
        }
        throw err;
      } finally {
        open = false;
        client.release(broken);
      }
    },
    close: () => pool.end(),
  };
}
