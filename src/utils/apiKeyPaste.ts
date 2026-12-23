export type ParsedPastedApiKey =
  | { ok: true; value: string }
  | { ok: false; message: string };

/**
 * Validates text read from the clipboard after the user explicitly clicks "粘贴".
 * The desktop pet is a non-focusable window, so direct Ctrl+V cannot reach its inputs.
 */
export function parsePastedApiKey(raw: unknown): ParsedPastedApiKey {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return { ok: false, message: '剪贴板为空，请先复制 API Key' };
  if (value.length > 512 || /\s/.test(value)) {
    return { ok: false, message: '剪贴板内容不像单个 API Key，请重新复制' };
  }
  return { ok: true, value };
}
