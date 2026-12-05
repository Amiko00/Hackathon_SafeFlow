import Database from 'better-sqlite3';
import { migrate } from './migrations.js';

export function openDatabase(filename: string): Database.Database {
  const db = new Database(filename);
  try {
    db.pragma('foreign_keys = ON');
    migrate(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
