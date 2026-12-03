import { MAX_SECRET_LENGTH, MAX_SECRETS, type AddSecretResult } from '@shared/secrets';
import { getTool, type ToolId } from '@shared/tools';

/**
 * Passwords for the current session, held in this process's memory only.
 *
 * Nothing here is ever written to disk, logged, or sent back to the window:
 * the renderer can add a password, ask how many there are and clear them, but
 * it cannot read one back. They leave this process only inside a task handed
 * to a worker, and are gone when the app quits.
 */
export class SecretVault {
  private readonly lists = new Map<ToolId, string[]>();

  add(toolId: ToolId, secret: string): AddSecretResult {
    const list = this.lists.get(toolId) ?? [];
    const count = list.length;
    if (!getTool(toolId).usesSecrets || secret === '') return { ok: false, count, reason: 'empty' };
    if (secret.length > MAX_SECRET_LENGTH) return { ok: false, count, reason: 'too-long' };
    if (list.includes(secret)) return { ok: false, count, reason: 'duplicate' };
    if (count >= MAX_SECRETS) return { ok: false, count, reason: 'full' };
    list.push(secret);
    this.lists.set(toolId, list);
    return { ok: true, count: list.length };
  }

  /** For handing to a worker only. Never expose this over IPC. */
  list(toolId: ToolId): readonly string[] {
    return this.lists.get(toolId) ?? [];
  }

  count(toolId: ToolId): number {
    return this.lists.get(toolId)?.length ?? 0;
  }

  clear(toolId: ToolId): void {
    const list = this.lists.get(toolId);
    if (!list) return;
    // Strings cannot be wiped in JavaScript; dropping every reference is the
    // most this process can do.
    list.length = 0;
    this.lists.delete(toolId);
  }

  clearAll(): void {
    for (const toolId of [...this.lists.keys()]) this.clear(toolId);
  }
}
