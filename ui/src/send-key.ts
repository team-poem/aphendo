type Key = { key: string; shiftKey: boolean; keyCode: number; nativeEvent: { isComposing: boolean } };

/** Enter sends, Shift+Enter breaks the line. Enter that ends a Korean IME composition (keyCode 229) only commits the syllable. */
export function isSendKey(e: Key): boolean {
  return e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229;
}
