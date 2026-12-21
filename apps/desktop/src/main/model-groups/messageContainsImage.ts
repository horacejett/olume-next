export function messageContainsImage(message: unknown, persistUserMessageContent?: unknown): boolean {
  if (message && typeof message === 'object') {
    const content = (message as { content?: unknown }).content;
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block && typeof block === 'object' && (block as { type?: unknown }).type === 'image') {
          return true;
        }
      }
    }
  }
  if (typeof persistUserMessageContent === 'string' && persistUserMessageContent.startsWith('{')) {
    try {
      const parsed = JSON.parse(persistUserMessageContent) as {
        images?: unknown[];
        files?: Array<{ category?: unknown }>;
      };
      if (Array.isArray(parsed.images) && parsed.images.length > 0) return true;
      if (Array.isArray(parsed.files) && parsed.files.some((f) => f?.category === 'image')) return true;
    } catch {
    }
  }
  return false;
}
