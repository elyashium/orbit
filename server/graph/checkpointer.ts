import type { RunnableConfig } from "@langchain/core/runnables";
import {
  BaseCheckpointSaver,
  WRITES_IDX_MAP,
  compareWritesSortKeys,
  copyCheckpoint,
  writesSortKey,
  type ChannelVersions,
  type Checkpoint,
  type CheckpointListOptions,
  type CheckpointMetadata,
  type CheckpointTuple,
  type PendingWrite,
} from "@langchain/langgraph-checkpoint";
import { sqlite, transaction } from "./sqlite.js";

/**
 * LangGraph checkpointer on Node's built-in SQLite. It follows LangGraph's own SqliteSaver (same
 * tables and queries), minus the native better-sqlite3 dependency and the migration for checkpoints
 * written by LangGraph versions before 0.2 (this database starts fresh). Every step of a chat turn is
 * saved under the campaign's thread, so a turn cut off by a restart can pick up where it stopped.
 */
type Row = {
  thread_id: string;
  checkpoint_ns: string;
  checkpoint_id: string;
  parent_checkpoint_id: string | null;
  type: string | null;
  checkpoint: Uint8Array | string;
  metadata: Uint8Array | string;
  pending_writes: string;
};
type WriteColumn = { task_id: string; channel: string; type: string | null; value: string | null; task_path: string; idx: number };

const SELECT = `
  SELECT thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, type, checkpoint, metadata,
    (SELECT json_group_array(json_object('task_id', pw.task_id, 'channel', pw.channel, 'type', pw.type,
       'value', CAST(pw.value AS TEXT), 'task_path', pw.task_path, 'idx', pw.idx))
     FROM writes AS pw
     WHERE pw.thread_id = checkpoints.thread_id AND pw.checkpoint_ns = checkpoints.checkpoint_ns
       AND pw.checkpoint_id = checkpoints.checkpoint_id) AS pending_writes
  FROM checkpoints`;

export class NodeSqliteSaver extends BaseCheckpointSaver {
  private ready = false;

  private setup() {
    if (this.ready) return;
    sqlite().exec(`
      CREATE TABLE IF NOT EXISTS checkpoints (
        thread_id TEXT NOT NULL, checkpoint_ns TEXT NOT NULL DEFAULT '', checkpoint_id TEXT NOT NULL,
        parent_checkpoint_id TEXT, type TEXT, checkpoint BLOB, metadata BLOB,
        PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id));
      CREATE TABLE IF NOT EXISTS writes (
        thread_id TEXT NOT NULL, checkpoint_ns TEXT NOT NULL DEFAULT '', checkpoint_id TEXT NOT NULL,
        task_id TEXT NOT NULL, task_path TEXT NOT NULL DEFAULT '', idx INTEGER NOT NULL, channel TEXT NOT NULL,
        type TEXT, value BLOB,
        PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id, task_id, idx));`);
    this.ready = true;
  }

  private async toTuple(row: Row, checkpoint_ns: string): Promise<CheckpointTuple> {
    const columns = (JSON.parse(row.pending_writes) as WriteColumn[])
      .map((column) => ({ key: writesSortKey(column.task_path ?? "", column.task_id, column.idx ?? 0), column }))
      .sort((a, b) => compareWritesSortKeys(a.key, b.key))
      .map((x) => x.column);
    const pendingWrites = await Promise.all(
      columns.map(async (w) => [w.task_id, w.channel, await this.serde.loadsTyped(w.type ?? "json", w.value ?? "")] as [string, string, unknown]),
    );
    const config = { configurable: { thread_id: row.thread_id, checkpoint_ns, checkpoint_id: row.checkpoint_id } };
    return {
      config,
      checkpoint: (await this.serde.loadsTyped(row.type ?? "json", row.checkpoint)) as Checkpoint,
      metadata: (await this.serde.loadsTyped(row.type ?? "json", row.metadata)) as CheckpointMetadata,
      parentConfig: row.parent_checkpoint_id ? { configurable: { thread_id: row.thread_id, checkpoint_ns, checkpoint_id: row.parent_checkpoint_id } } : undefined,
      pendingWrites,
    };
  }

  async getTuple(config: RunnableConfig): Promise<CheckpointTuple | undefined> {
    this.setup();
    const { thread_id, checkpoint_ns = "", checkpoint_id } = config.configurable ?? {};
    const row = (
      checkpoint_id
        ? sqlite().prepare(`${SELECT} WHERE thread_id = ? AND checkpoint_ns = ? AND checkpoint_id = ?`).get(thread_id, checkpoint_ns, checkpoint_id)
        : sqlite().prepare(`${SELECT} WHERE thread_id = ? AND checkpoint_ns = ? ORDER BY checkpoint_id DESC LIMIT 1`).get(thread_id, checkpoint_ns)
    ) as Row | undefined;
    return row ? this.toTuple(row, checkpoint_ns) : undefined;
  }

  async *list(config: RunnableConfig, options?: CheckpointListOptions): AsyncGenerator<CheckpointTuple> {
    this.setup();
    const { limit, before } = options ?? {};
    const where: string[] = [];
    const args: string[] = [];
    const thread_id = config.configurable?.thread_id;
    const checkpoint_ns = config.configurable?.checkpoint_ns;
    if (thread_id) (where.push("thread_id = ?"), args.push(thread_id));
    if (checkpoint_ns != null) (where.push("checkpoint_ns = ?"), args.push(checkpoint_ns));
    if (before?.configurable?.checkpoint_id) (where.push("checkpoint_id < ?"), args.push(before.configurable.checkpoint_id));
    const sql = `${SELECT}${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY checkpoint_id DESC${limit ? ` LIMIT ${Number(limit)}` : ""}`;
    for (const row of sqlite().prepare(sql).all(...args) as Row[]) yield this.toTuple(row, row.checkpoint_ns);
  }

  async put(config: RunnableConfig, checkpoint: Checkpoint, metadata: CheckpointMetadata, _versions?: ChannelVersions): Promise<RunnableConfig> {
    this.setup();
    const thread_id = config.configurable?.thread_id;
    const checkpoint_ns = config.configurable?.checkpoint_ns ?? "";
    if (!thread_id) throw new Error('Missing "thread_id" in config.configurable.');
    const [[type1, body], [type2, meta]] = await Promise.all([this.serde.dumpsTyped(copyCheckpoint(checkpoint)), this.serde.dumpsTyped(metadata)]);
    if (type1 !== type2) throw new Error("Checkpoint and metadata serialized to different types.");
    sqlite()
      .prepare("INSERT OR REPLACE INTO checkpoints (thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, type, checkpoint, metadata) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(thread_id, checkpoint_ns, checkpoint.id, config.configurable?.checkpoint_id ?? null, type1, body as Uint8Array, meta as Uint8Array);
    return { configurable: { thread_id, checkpoint_ns, checkpoint_id: checkpoint.id } };
  }

  async putWrites(config: RunnableConfig, writes: PendingWrite[], taskId: string, taskPath?: string): Promise<void> {
    this.setup();
    const { thread_id, checkpoint_ns = "", checkpoint_id } = config.configurable ?? {};
    if (!thread_id || !checkpoint_id) throw new Error("Missing thread_id or checkpoint_id in config.configurable.");
    const special = writes.every(([channel]) => channel in WRITES_IDX_MAP);
    const rows = await Promise.all(
      writes.map(async ([channel, value], idx) => {
        const [type, body] = await this.serde.dumpsTyped(value);
        return [thread_id, checkpoint_ns, checkpoint_id, taskId, taskPath ?? "", WRITES_IDX_MAP[channel] ?? idx, channel, type, body as Uint8Array] as const;
      }),
    );
    const stmt = sqlite().prepare(
      `INSERT ${special ? "OR REPLACE" : "OR IGNORE"} INTO writes (thread_id, checkpoint_ns, checkpoint_id, task_id, task_path, idx, channel, type, value) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    transaction(() => rows.forEach((r) => stmt.run(...r)));
  }

  async deleteThread(threadId: string): Promise<void> {
    this.setup();
    transaction(() => {
      sqlite().prepare("DELETE FROM checkpoints WHERE thread_id = ?").run(threadId);
      sqlite().prepare("DELETE FROM writes WHERE thread_id = ?").run(threadId);
    });
  }
}
