import assert from "node:assert/strict";
import { isSendKey } from "./send-key.ts";

const key = (over: Partial<{ key: string; shiftKey: boolean; keyCode: number; isComposing: boolean }> = {}) => ({
  key: over.key ?? "Enter", shiftKey: over.shiftKey ?? false, keyCode: over.keyCode ?? 13, nativeEvent: { isComposing: over.isComposing ?? false },
});
assert.equal(isSendKey(key()), true, "plain Enter sends");
assert.equal(isSendKey(key({ shiftKey: true })), false, "Shift+Enter is a newline");
assert.equal(isSendKey(key({ isComposing: true })), false, "Enter finishing a Hangul syllable does not send");
assert.equal(isSendKey(key({ keyCode: 229 })), false, "WebView2 reports composition as keyCode 229");
assert.equal(isSendKey(key({ key: "a", keyCode: 65 })), false);
