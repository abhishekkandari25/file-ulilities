import { MAX_SECRET_LENGTH, MAX_SECRETS } from '@shared/secrets';
import { getTool, type ToolId } from '@shared/tools';

/**
 * The passwords for the current session, as last typed in the window, held
 * in this process's memory only.
 *
 * Nothing here is ever written to disk or logged. The list leaves this
 * process only inside a task handed to a worker, and is gone when the window
 * closes or the app quits.
 */
export class SecretVault {
  private readonly lists = new Map<ToolId, string[]>();

  /** Replaces a tool's list. Returns how many passwords were kept. */
  set(toolId: ToolId, secrets: readonly string[]): number {
    this.clear(toolId);
    if (!getTool(toolId).usesSecrets) return 0;
    const kept = secrets
      .filter((secret) => secret !== '' && secret.length <= MAX_SECRET_LENGTH)
      .slice(0, MAX_SECRETS);
    if (kept.length > 0) this.lists.set(toolId, kept);
    return kept.length;
  }

  /** For handing to a worker only. Never expose this over IPC. */
  list(toolId: ToolId): readonly string[] {
    return this.lists.get(toolId) ?? [];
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
