// @ts-nocheck -- run directly with `node --test src/editor/secretMarkdown.test.ts`.
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSecretMarkdown,
  buildSecretMarkdownFromPayload,
  canonicalizeSecretPayload,
  cleanSecretLabelText,
  decodeSecretPayload,
  encodeSecretPayload,
  escapeSecretDisplay,
  findInlineCodeSpans,
  guardSecretTokenAfterTrailingBackslashes,
  maskInlineSecretSyntax,
  normalizeSecretLabelText,
  readInlineSecretTokenAt,
  replaceInlineSecretTokens,
  renderExportCodeBlock,
  SECRET_LABEL_MAX_CHARS,
  SECRET_EXPORT_PLACEHOLDER,
  secretFieldHtml,
  secretFieldLabelText,
  secretPayloadFromBlock,
  unescapeSecretDisplay,
} from "./secretMarkdown.ts";

const BLOCK = {
  v: 1,
  id: "sec_test_01",
  alg: "chacha20-poly1305",
  nonce: "bm9uY2U",
  ciphertext: "Y2lwaGVydGV4dA",
};

function base64Url(text) {
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeBase64UrlJson(payload) {
  const padded = payload.replace(/-/g, "+").replace(/_/g, "/") + "===".slice(0, (4 - (payload.length % 4)) % 4);
  return new TextDecoder().decode(Uint8Array.from(atob(padded), (char) => char.charCodeAt(0)));
}

test("secret payload is unpadded base64url compact JSON with fixed keys", () => {
  const payload = encodeSecretPayload(BLOCK);
  assert.match(payload, /^[A-Za-z0-9_-]+$/);
  assert.equal(payload.includes("="), false);
  assert.equal(
    decodeBase64UrlJson(payload),
    '{"v":1,"id":"sec_test_01","alg":"chacha20-poly1305","nonce":"bm9uY2U","ciphertext":"Y2lwaGVydGV4dA"}',
  );
  assert.deepEqual(decodeSecretPayload(payload), BLOCK);
  assert.equal(canonicalizeSecretPayload(payload), payload);
  assert.deepEqual(decodeSecretPayload(canonicalizeSecretPayload(payload)), BLOCK);
});

test("canonicalising payloads is idempotent and drops unknown JSON keys", () => {
  const noisy = base64Url(
    '{"extra":"x","ciphertext":"Y2lwaGVydGV4dA","nonce":"bm9uY2U","alg":"chacha20-poly1305","id":"sec_test_01","v":1}',
  );
  const canonical = canonicalizeSecretPayload(noisy);
  assert.equal(canonical, encodeSecretPayload(BLOCK));
  assert.equal(canonicalizeSecretPayload(canonical), canonical);
  assert.equal(canonicalizeSecretPayload(encodeSecretPayload(BLOCK)), encodeSecretPayload(BLOCK));
});

test("malformed payloads are rejected instead of producing a broken token", () => {
  assert.equal(decodeSecretPayload(""), null);
  assert.equal(decodeSecretPayload("not base64!"), null);
  assert.equal(decodeSecretPayload("abc="), null);
  assert.equal(decodeSecretPayload(base64Url("not json")), null);
  assert.equal(decodeSecretPayload(base64Url("[]")), null);
  const missing = { ...BLOCK, ciphertext: "" };
  assert.equal(secretPayloadFromBlock(missing), null);
  assert.equal(canonicalizeSecretPayload(base64Url(JSON.stringify({ v: 1, id: "sec_x" }))), null);
  assert.equal(canonicalizeSecretPayload(base64Url(JSON.stringify({ ...BLOCK, id: " " }))), null);
  assert.equal(secretPayloadFromBlock({ ...BLOCK, v: Number.NaN }), null);
  assert.throws(() => encodeSecretPayload({ ...BLOCK, alg: "" }), /无效的密文引用/);
});

test("display text escapes only backslashes and closing brackets, and round-trips", () => {
  const label = "显示]文本\\路径";
  const escaped = escapeSecretDisplay(label);
  assert.equal(escaped, "显示\\]文本\\\\路径");
  assert.equal(unescapeSecretDisplay(escaped), label);
  assert.equal(unescapeSecretDisplay("keep\\n"), "keep\\n");
  assert.equal(unescapeSecretDisplay("a\\\\\\]b"), "a\\]b");
  assert.equal(normalizeSecretLabelText("a\r\nb\u200b c\u00a0"), "a b c ");
  assert.equal(normalizeSecretLabelText(""), "");
  assert.equal(escapeSecretDisplay(""), "");
});

test("labels fold controls and line separators to spaces and cap at 160 code points", () => {
  assert.equal(cleanSecretLabelText("a\u0007b\u2028c\u2029d\te\u0085f"), "a b c d e f");
  assert.equal(cleanSecretLabelText("a\r\nb\nc"), "a b c");
  assert.equal(normalizeSecretLabelText("a\u0007b\u2028c\u2029d\te\u0085f"), "a b c d e f");
  assert.equal(normalizeSecretLabelText(""), "");
  assert.equal(SECRET_LABEL_MAX_CHARS, 160);

  const long = "密".repeat(161);
  assert.equal(normalizeSecretLabelText(long), "密".repeat(160));
  assert.equal(Array.from(normalizeSecretLabelText(long)).length, 160);
  const emoji = normalizeSecretLabelText("😀".repeat(161));
  assert.equal(Array.from(emoji).length, 160);
  assert.equal(emoji, "😀".repeat(160));

  const payload = encodeSecretPayload(BLOCK);
  const token = buildSecretMarkdownFromPayload(long, payload);
  assert.equal(token, `[${"密".repeat(160)}](vein-secret:${payload})`);
  let parsed = null;
  const rewritten = replaceInlineSecretTokens(token, (found) => {
    parsed = found;
    return "ok";
  });
  assert.equal(rewritten, "ok");
  assert.equal(parsed.payload, payload);
  assert.equal(parsed.label, "密".repeat(160));
  // Loading an externally authored token with a longer display defensively
  // truncates the label while preserving the ciphertext reference.
  const rawLongToken = `[${"密".repeat(161)}](vein-secret:${payload})`;
  let parsedLong = null;
  replaceInlineSecretTokens(rawLongToken, (found) => {
    parsedLong = found;
    return "ok";
  });
  assert.equal(parsedLong.label, "密".repeat(160));
  assert.equal(parsedLong.payload, payload);
  assert.deepEqual(parsedLong.block, BLOCK);
  assert.equal(buildSecretMarkdownFromPayload("a\u0007b", payload), `[a b](vein-secret:${payload})`);
  const html = secretFieldHtml(long, BLOCK);
  assert.ok(html.includes(`>${"密".repeat(160)}</span>`));
  assert.equal(html.includes(`>${"密".repeat(161)}</span>`), false);
  assert.equal(html.includes(`data-secret="${payload}"`), true);
});

test("inline secret Markdown round-trips through the token scanner", () => {
  const payload = encodeSecretPayload(BLOCK);
  const label = "显示]文本\\路径";
  const markdown = buildSecretMarkdown(label, BLOCK);
  assert.equal(markdown, `[显示\\]文本\\\\路径](vein-secret:${payload})`);

  const seen = [];
  const rewritten = replaceInlineSecretTokens(`前 ${markdown} 中 [普通] 后`, (token) => {
    seen.push(token);
    return token.block ? `字段:${token.label}:${token.payload}` : `降级:${token.label}`;
  });
  assert.equal(rewritten, `前 字段:${label}:${payload} 中 [普通] 后`);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].label, label);
  assert.equal(seen[0].payload, payload);
  assert.deepEqual(seen[0].block, BLOCK);
});

test("empty display text stays a valid encrypted field through build, scan and markup", () => {
  const payload = encodeSecretPayload(BLOCK);
  const markdown = buildSecretMarkdownFromPayload("", payload);
  assert.equal(markdown, `[](vein-secret:${payload})`);
  assert.equal(buildSecretMarkdown("", BLOCK), markdown);
  assert.equal(buildSecretMarkdownFromPayload("  ", payload), `[  ](vein-secret:${payload})`);

  const seen = [];
  const rewritten = replaceInlineSecretTokens(`前 ${markdown} 后`, (token) => {
    seen.push(token);
    return `<field:${token.label}:${token.payload}>`;
  });
  assert.equal(rewritten, `前 <field::${payload}> 后`);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].start, 2);
  assert.equal(seen[0].label, "");
  assert.equal(seen[0].payload, payload);
  assert.deepEqual(seen[0].block, BLOCK);

  const html = secretFieldHtml("", BLOCK);
  assert.equal(
    html,
    `<span class="vein-secret-field" data-secret="${payload}"><span class="vein-secret-mark" aria-hidden="true" contenteditable="false"></span><span class="vein-secret-label"></span></span>`,
  );
  assert.equal(secretFieldHtml("", payload), html);
  assert.equal(secretFieldHtml("  ", BLOCK).includes(`>  </span>`), true);
});

test("labels containing token-shaped text are still one unambiguous field", () => {
  const label = "a](vein-secret:fake)\\]b";
  const markdown = buildSecretMarkdown(label, BLOCK);
  let parsed = null;
  const rewritten = replaceInlineSecretTokens(markdown, (token) => {
    parsed = token;
    return "field";
  });
  assert.equal(rewritten, "field");
  assert.equal(parsed.label, label);
  assert.deepEqual(parsed.block, BLOCK);
});

test("malformed tokens degrade to plain label text and never become fields", () => {
  const payload = encodeSecretPayload(BLOCK);
  const badPayload = base64Url('{"v":1,"id":"sec_test_01"}');
  const badToken = `[秘密](vein-secret:${badPayload})`;
  assert.equal(buildSecretMarkdownFromPayload("秘密", badPayload), null);

  const tokens = [];
  const rewritten = replaceInlineSecretTokens(
    `${badToken} 与 [](vein-secret:${payload}) 与 [](vein-secret:${badPayload})`,
    (token) => {
      tokens.push(token);
      return token.block ? "<field>" : token.label;
    },
  );
  assert.equal(rewritten, "秘密 与 <field> 与 ");
  assert.equal(tokens.length, 3);
  assert.equal(tokens[0].block, null);
  assert.equal(tokens[0].payload, "");
  assert.equal(tokens[0].label, "秘密");
  assert.equal(tokens[1].label, "");
  assert.equal(tokens[1].payload, payload);
  assert.deepEqual(tokens[1].block, BLOCK);
  assert.equal(tokens[2].block, null);
});

test("non-token brackets, wikilinks and code-like text stay untouched", () => {
  const payload = encodeSecretPayload(BLOCK);
  const codeLiteral = `[x](vein-secret:${payload})`;
  const realToken = `[真实](vein-secret:${payload})`;
  const source = `[[目标|标签]] [普通](https://example.com) \`${codeLiteral}\` ${realToken}`;
  const calls = [];
  const output = replaceInlineSecretTokens(source, (token) => {
    calls.push(token);
    return "changed";
  });
  assert.equal(output, `[[目标|标签]] [普通](https://example.com) \`${codeLiteral}\` changed`);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].label, "真实");
  assert.equal(calls[0].payload, payload);
  // The inline code span really contains a valid token shape; it stays literal.
  const codeStart = source.indexOf("`[x]");
  const insideCode = readInlineSecretTokenAt(source, codeStart + 1);
  assert.equal(insideCode?.label, "x");
  assert.equal(insideCode?.payload, payload);
});

test("inline code spans follow core run-length, multiline, escape and unmatched rules", () => {
  const spans = (source) =>
    findInlineCodeSpans(source).map((span) => ({
      ticks: span.ticks,
      content: source.slice(span.contentStart, span.contentEnd),
    }));
  assert.deepEqual(spans("`code`"), [{ ticks: 1, content: "code" }]);
  assert.deepEqual(spans("``a ` b``"), [{ ticks: 2, content: "a ` b" }]);
  assert.deepEqual(spans("````x```y````"), [{ ticks: 4, content: "x```y" }]);
  assert.deepEqual(spans("``a```"), [], "closing run must have the exact opener length");
  assert.deepEqual(spans("`open"), [], "unmatched opener stays literal");
  assert.deepEqual(spans("\\`not code`"), [], "escaped opener is literal");
  assert.deepEqual(spans("\\\\`code`"), [{ ticks: 1, content: "code" }]);
  assert.deepEqual(spans("``跨行\n`x`\n仍为代码``"), [{ ticks: 2, content: "跨行\n`x`\n仍为代码" }]);
  assert.deepEqual(spans("``跨行\n\n仍为代码``"), [], "a blank line ends the paragraph; a span cannot cross it");
  assert.deepEqual(spans("前文 ``a\nb`` 后文 `c`"), [
    { ticks: 2, content: "a\nb" },
    { ticks: 1, content: "c" },
  ]);
});

test("replaceInlineSecretTokens keeps multiline/multi-backtick examples literal and still replaces real fields", () => {
  const payload = encodeSecretPayload(BLOCK);
  const field = `[真实](vein-secret:${payload})`;
  const example = `[示例](vein-secret:${payload})`;
  const source = `\`\`跨行 \`小\` ${example}\n仍为代码\`\` 后文 ${field}`;
  const seen = [];
  const rewritten = replaceInlineSecretTokens(source, (token) => {
    seen.push(token);
    return `<${token.label}:${token.payload}>`;
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].label, "真实");
  assert.equal(seen[0].payload, payload);
  assert.equal(rewritten, `\`\`跨行 \`小\` ${example}\n仍为代码\`\` 后文 <真实:${payload}>`);

  const multi = `前 \`\`a \` b\`\` ${field} 后`;
  const multiSeen = [];
  replaceInlineSecretTokens(multi, (token) => {
    multiSeen.push(token.label);
    return "F";
  });
  assert.deepEqual(multiSeen, ["真实"]);

  const unmatched = `未闭合 \` 之后 ${field}`;
  const unmatchedSeen = [];
  const unmatchedOut = replaceInlineSecretTokens(unmatched, (token) => {
    unmatchedSeen.push(token.label);
    return "F";
  });
  assert.deepEqual(unmatchedSeen, ["真实"]);
  assert.ok(unmatchedOut.startsWith("未闭合 ` 之后 F"));

  const escapedOpen = "\\`" + field + "`";
  const escapedOpenSeen = [];
  replaceInlineSecretTokens(escapedOpen, (token) => {
    escapedOpenSeen.push(token.label);
    return "F";
  });
  assert.deepEqual(escapedOpenSeen, ["真实"]);

  const escapedField = "\\" + field;
  const escapedSeen = [];
  const escapedOut = replaceInlineSecretTokens(escapedField, (token) => {
    escapedSeen.push(token.label);
    return "F";
  });
  assert.equal(escapedSeen.length, 0, "an odd backslash escapes the token opener");
  assert.equal(escapedOut, escapedField);
  const doubledSeen = [];
  replaceInlineSecretTokens("\\\\" + field, (token) => {
    doubledSeen.push(token.label);
    return "F";
  });
  assert.deepEqual(doubledSeen, ["真实"]);

  const multilineSeen = [];
  replaceInlineSecretTokens(`第一行 ${field}\n第二行 [第二](vein-secret:${payload})`, (token) => {
    multilineSeen.push(token.label);
    return "F";
  });
  assert.deepEqual(multilineSeen, ["真实", "第二"]);
});

test("field markup escapes labels, keeps empty labels and refuses invalid payloads", () => {
  const payload = encodeSecretPayload(BLOCK);
  const html = secretFieldHtml('a<b>&"\'', BLOCK);
  assert.equal(
    html,
    `<span class="vein-secret-field" data-secret="${payload}"><span class="vein-secret-mark" aria-hidden="true" contenteditable="false"></span><span class="vein-secret-label">a&lt;b&gt;&amp;&quot;&#39;</span></span>`,
  );
  // Rebuilding from the canonical payload yields the exact same markup.
  assert.equal(secretFieldHtml('a<b>&"\'', payload), html);
  assert.equal(canonicalizeSecretPayload(payload), payload);
  assert.equal(secretFieldHtml("标签", "bad!payload"), "标签");
  assert.equal(secretFieldHtml("", "bad!payload"), "");
  assert.equal(secretFieldHtml("", BLOCK), secretFieldHtml("", payload));
  assert.equal(buildSecretMarkdownFromPayload("", "bad!payload"), null);
});

test("field label extraction flattens breaks/markup and falls back to field text", () => {
  const text = (value) => ({ nodeType: 3, nodeValue: value });
  const element = (tagName, childNodes = []) => ({ nodeType: 1, tagName, childNodes });
  const label = element("SPAN", [text("a"), element("BR"), element("STRONG", [text("b")])]);
  const field = { childNodes: [], querySelector: () => label };
  assert.equal(secretFieldLabelText(field), "a b");

  const broken = { childNodes: [text("fa"), element("BR"), text("ll")], querySelector: () => null };
  assert.equal(secretFieldLabelText(broken), "fa ll");

  // An existing empty label stays empty; stray text outside the label is not
  // adopted as display text (it is injected markup, not the label).
  const emptyLabel = element("SPAN", []);
  const injected = { childNodes: [text("注入")], querySelector: () => emptyLabel };
  assert.equal(secretFieldLabelText(injected), "");
});

test("odd trailing backslashes before a token are neutralised for shared Markdown parsing", () => {
  const payload = encodeSecretPayload(BLOCK);
  const token = buildSecretMarkdown("显示", BLOCK);
  // Mirrors the shared Rust scanner: a backslash skips the next character,
  // and a recognised field is replaced by its visible display text.
  const sharedMask = (source) => {
    let output = "";
    let cursor = 0;
    while (cursor < source.length) {
      const char = source[cursor];
      if (char === "\\") {
        output += source.slice(cursor, Math.min(cursor + 2, source.length));
        cursor += 2;
        continue;
      }
      if (char === "[") {
        const parsed = readInlineSecretTokenAt(source, cursor);
        if (parsed?.block) {
          output += parsed.label;
          cursor = parsed.end;
          continue;
        }
      }
      output += char;
      cursor += 1;
    }
    return output;
  };

  for (const count of [1, 2, 3, 4]) {
    const preceding = `前文${"\\".repeat(count)}`;
    const guarded = guardSecretTokenAfterTrailingBackslashes(preceding, token);
    const combined = preceding + guarded;
    assert.equal(guarded.startsWith("\\"), count % 2 === 1, `count=${count}`);
    const bracket = combined.indexOf("[");
    assert.ok(bracket > 0);
    const run = combined.slice(0, bracket).match(/\\+$/)?.[0].length ?? 0;
    assert.equal(run % 2, 0, `the opening bracket must not be escaped for count=${count}`);

    const masked = sharedMask(combined);
    assert.equal(masked.includes(payload), false, `payload leaked for count=${count}`);
    assert.ok(masked.includes("显示"), "the shared parser still recognises the field");

    // Frontend token scanning also recognises the field and round-trips its payload.
    let parsed = null;
    const frontend = replaceInlineSecretTokens(combined, (found) => {
      if (!found.block) return found.label;
      parsed = found;
      return "[field]";
    });
    assert.equal(parsed?.label, "显示");
    assert.equal(parsed?.payload, payload);
    assert.ok(frontend.endsWith("[field]"));

    if (count % 2 === 1) {
      const unguarded = sharedMask(preceding + token);
      assert.ok(unguarded.includes(payload), "without the guard an odd trailing slash leaks the payload");
    }
  }
  assert.equal(guardSecretTokenAfterTrailingBackslashes("前文", token), token);
  assert.equal(guardSecretTokenAfterTrailingBackslashes("前文\\\\", token), token);
  assert.equal(guardSecretTokenAfterTrailingBackslashes("前文\\", token), `\\${token}`);
});

test("export text masking removes tokens and payloads from headings, table cells and inline code", () => {
  const payload = encodeSecretPayload(BLOCK);
  const field = `[显示](vein-secret:${payload})`;
  assert.equal(maskInlineSecretSyntax(`标题 ${field} 结尾`), "标题 显示 结尾");
  assert.equal(maskInlineSecretSyntax(`表头 [字段显示](vein-secret:${payload}) 列`), "表头 字段显示 列");
  assert.equal(maskInlineSecretSyntax(`代码 \`${field}\` 示例`), "代码 `显示` 示例");
  assert.equal(maskInlineSecretSyntax("\\" + field), "\\显示");
  assert.equal(maskInlineSecretSyntax(field + field), "显示显示");
  assert.equal(maskInlineSecretSyntax(`[坏](vein-secret:${payload}`), "坏");
  assert.equal(maskInlineSecretSyntax("[坏](vein-secret:%%%not-base64)"), "坏");
  assert.equal(maskInlineSecretSyntax(`[坏](vein-secret:${payload}) 后文`), "坏 后文");

  const residual = maskInlineSecretSyntax(`残留 ](vein-secret:${payload}) 文本`);
  assert.equal(residual.includes("](vein-secret:"), false);
  assert.equal(residual.includes(payload), false);
  assert.ok(residual.includes("残留") && residual.includes("文本"));

  const bare = maskInlineSecretSyntax(`示例 vein-secret:${payload} 结束`);
  assert.equal(bare.includes("vein-secret:"), false);
  assert.equal(bare.includes(payload), false);
  assert.ok(bare.includes("示例") && bare.includes("结束"));
  assert.equal(maskInlineSecretSyntax(buildSecretMarkdown("a\\b]c", BLOCK)), "a\\b]c");
  assert.equal(maskInlineSecretSyntax("普通文本 `code` $价格"), "普通文本 `code` $价格");
});

test("legacy vein-secret fences export only a ciphertext-free placeholder", () => {
  const ciphertextBody =
    '{"v":1,"id":"sec_legacy","alg":"chacha20-poly1305","nonce":"bm9uY2U","ciphertext":"LEAKME-ciphertext"}';
  const secretHtml = renderExportCodeBlock("vein-secret", ciphertextBody);
  assert.equal(secretHtml, `<p class="secret-placeholder">${SECRET_EXPORT_PLACEHOLDER}</p>`);
  assert.equal(secretHtml.includes("LEAKME"), false);
  assert.equal(secretHtml.includes("vein-secret"), false);
  assert.equal(secretHtml.includes("ciphertext"), false);
  assert.equal(secretHtml.includes("{"), false);
  assert.equal(SECRET_EXPORT_PLACEHOLDER.includes("vein-secret"), false);
  assert.equal(renderExportCodeBlock(" VEIN-SECRET ", ciphertextBody), secretHtml);

  assert.equal(
    renderExportCodeBlock("rust", "fn main() { let x = a < b && c > d; }"),
    '<pre><code class="language-rust">fn main() { let x = a &lt; b &amp;&amp; c &gt; d; }</code></pre>',
  );
  assert.equal(
    renderExportCodeBlock(undefined, "plain <code>"),
    '<pre><code class="language-text">plain &lt;code&gt;</code></pre>',
  );
  assert.equal(
    renderExportCodeBlock("json", '{"vein-secret":"literal"}'),
    '<pre><code class="language-json">{&quot;vein-secret&quot;:&quot;literal&quot;}</code></pre>',
  );

  // A regular code fence may hold an inline-token example; the ciphertext
  // payload is masked while the surrounding code text stays readable.
  const payload = encodeSecretPayload(BLOCK);
  const inlineExample = `[示例](vein-secret:${payload})`;
  const markdownExample = renderExportCodeBlock("markdown", `展示 ${inlineExample} 示例`);
  assert.equal(markdownExample, '<pre><code class="language-markdown">展示 示例 示例</code></pre>');
  assert.equal(markdownExample.includes("vein-secret"), false);
  assert.equal(markdownExample.includes(payload), false);
});
