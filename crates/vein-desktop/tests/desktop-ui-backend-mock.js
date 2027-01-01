// Preload script for the native-save/deferred-prune UI regression.
// Installed with Page.addScriptToEvaluateOnNewDocument before navigation so
// the app starts in real-backend mode without a Tauri process.
(() => {
  const b64url = (value) => {
    const bytes = new TextEncoder().encode(String(value));
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  };
  const encodePayload = (block) =>
    b64url(
      JSON.stringify({
        v: block.v,
        id: block.id,
        alg: block.alg,
        nonce: block.nonce,
        ciphertext: block.ciphertext,
      }),
    );

  const metadata = {
    summary: "测试摘要",
    kind: "knowledge",
    status: "active",
    folder: "",
    tags: ["测试"],
    appliesTo: [],
    sources: [],
    reviewAfter: "",
    expiresAt: "",
    supersededBy: "",
  };
  const verification = {
    trust: "trusted",
    reviewRequired: false,
    verifiedBy: "human",
    verifiedAt: "2026-12-29T00:00:00Z",
    verificationBasis: "测试",
    nextReview: "",
    reviewedBy: "human",
    reviewedAt: "2026-12-29T00:00:00Z",
    reviewBasis: "测试",
    bodyChanged: false,
    staleReason: "",
  };
  const note = {
    id: "backend-secret-note",
    path: "/tmp/vault/backend-secret-note.md",
    revision: "rev-1",
    title: "保存流程测试",
    aliases: [],
    markdown: "保存前的正文，用于后端保存与延迟清理回归。",
    metadata,
    verification,
    updatedAt: "刚刚更新",
    warnings: [],
  };
  const state = {
    notes: [note],
    /** Full bodies kept by the mock so a lazy bootstrap can hand them out on vein_read. */
    fullMarkdown: new Map([[note.id, note.markdown]]),
    /** Note ids sent metadata-only from workspace_bootstrap. */
    lazyNotes: new Set(),
    secrets: new Map(),
    calls: [],
    failSave: false,
    failPrune: false,
    keepPrune: false,
    createSeq: 0,
    updateSeq: 0,
    revisionSeq: 1,
    callbackSeq: 0,
    callbacks: new Map(),
    notifications: [],
    runtimeSettings: null,
  };
  window.__backend = state;

  const runtime = () => ({
    vault: "/tmp/vault",
    configDir: "/tmp/config",
    configFile: "/tmp/config/runtime.json",
    cacheDir: "/tmp/cache",
    settings: state.runtimeSettings ?? {
      http: {
        enabled: false,
        bind_addr: "127.0.0.1",
        port: 0,
        permissions: [],
        write_mode: "read-only",
        write_enabled: false,
        allow_delete: false,
        bearer_token: null,
      },
      https: {
        enabled: false,
        bind_addr: "127.0.0.1",
        port: 0,
        permissions: [],
        write_mode: "read-only",
        write_enabled: false,
        allow_delete: false,
        bearer_token: null,
        tls_cert_pem: null,
        tls_key_pem: null,
        tls_auto_generated: false,
        tls_cert_path: null,
        tls_key_path: null,
      },
      background: {
        tray_resident: false,
        autostart: false,
        patrol: {
          enabled: false,
          schedule: { kind: "daily", hour: 9, minute: 30 },
          scope: { review_expired: true, link_structure: true, index_health: true },
          notifications_paused: false,
        },
        system_notifications: false,
        in_app_notifications: false,
        include_titles_in_notifications: false,
      },
      ui: {
        graph_layout: "circle",
        graph_mode: "classic",
        graph_show_isolated: false,
        graph_show_broken: false,
        graph_max_nodes: 200,
        graph_tag_filter: "",
        editor_mode_default: "edit",
        theme: "dark",
        language: "zh-CN",
        archived_origin: {},
        note_style: {
          page_width: "default",
          body_size: 14,
          paragraph_spacing: "normal",
          autospace: true,
        },
      },
    },
    stdioEnabled: false,
    stdioPermissions: [],
    stdioMode: "read-only",
    stdioAllowDelete: false,
    httpStatus: {
      running: false,
      scheme: null,
      bound_addr: null,
      error: null,
      http_running: false,
      http_bound_addr: null,
      http_error: null,
      https_running: false,
      https_bound_addr: null,
      https_error: null,
    },
    recentPatrol: null,
    notifications: state.notifications.map((item) => ({ ...item })),
    indexDocuments: 0,
    indexGeneration: "test",
    logs: [],
  });

  const handlers = {
    workspace_bootstrap: () => ({
      workspace: {
        vault: "/tmp/vault",
        configDir: "/tmp/config",
        defaultVault: true,
        notes: state.notes.map((entry) => {
          const lazy = state.lazyNotes.has(entry.id);
          return {
            ...entry,
            ...(lazy ? { contentLoaded: false, markdown: "", revision: "" } : {}),
            metadata: { ...entry.metadata },
            verification: { ...entry.verification },
          };
        }),
        warnings: [],
      },
      runtime: runtime(),
    }),
    shell_capabilities: () => ({ trayAvailable: false }),
    vein_folders: () => ({ defaultFolder: "", folders: [], warnings: [] }),
    vein_read: (args) => {
      state.calls.push({ cmd: "vein_read", args });
      const current = state.notes.find((entry) => entry.id === args.id);
      if (!current) throw "NOTE_NOT_FOUND: " + args.id;
      const markdown = state.fullMarkdown.get(current.id) ?? current.markdown ?? "";
      current.contentLoaded = true;
      current.markdown = markdown;
      if (!current.revision) current.revision = "rev-lazy";
      return {
        ...current,
        contentLoaded: true,
        markdown,
        metadata: { ...current.metadata },
        verification: { ...current.verification },
      };
    },
    vein_graph: () => {
      state.calls.push({ cmd: "vein_graph" });
      return { nodes: [], links: [], diagnostics: [] };
    },
    vein_search: (args) => {
      state.calls.push({ cmd: "vein_search", args });
      const query = String(args.query || "").toLocaleLowerCase();
      const results = state.notes
        .filter((entry) => {
          const text = [entry.title, entry.markdown || "", ...(entry.metadata.tags || [])].join(" ").toLocaleLowerCase();
          return !query || text.includes(query);
        })
        .slice(0, 30)
        .map((entry) => ({
          id: entry.id,
          title: entry.title,
          tag: (entry.metadata.tags || []).join(" · ") || "未分组",
          snippet: (entry.markdown || "").slice(0, 60),
        }));
      return { results, warnings: [] };
    },
    app_info: () => ({
      name: "Vein",
      identifier: "dev.vein.ui-test",
      version: "0.1.0",
      channel: "preview",
      shell: "tauri",
      vault: "/tmp/vault",
      hidden: false,
    }),
    window_is_maximized: () => false,
    window_set_fullscreen: () => null,
    "plugin:event|listen": () => 1,
    "plugin:event|unlisten": () => null,
    runtime_snapshot: () => runtime(),
    runtime_save_settings: (args) => {
      state.calls.push({ cmd: "runtime_save_settings", args });
      if (args.settings) state.runtimeSettings = args.settings;
      return runtime();
    },
    runtime_mark_notification_read: (args) => {
      state.calls.push({ cmd: "runtime_mark_notification_read", args });
      state.notifications = state.notifications.map((item) =>
        item.id === args.id ? { ...item, unread: false } : item,
      );
      return runtime();
    },
    runtime_mark_all_notifications_read: () => {
      state.calls.push({ cmd: "runtime_mark_all_notifications_read" });
      state.notifications = state.notifications.map((item) => ({ ...item, unread: false }));
      return runtime();
    },
    runtime_clear_all_notifications: () => {
      state.calls.push({ cmd: "runtime_clear_all_notifications" });
      state.notifications = [];
      return runtime();
    },
    runtime_clear_read_notifications: () => {
      state.calls.push({ cmd: "runtime_clear_read_notifications" });
      state.notifications = state.notifications.filter((item) => item.unread);
      return runtime();
    },
    vein_save: (args) => {
      state.calls.push({ cmd: "vein_save", args });
      if (state.failSave) throw "REVISION_CONFLICT: disk changed";
      const request = args.request || {};
      const current = state.notes.find((entry) => entry.id === request.id) || state.notes[0];
      state.revisionSeq += 1;
      current.revision = "rev-" + state.revisionSeq;
      current.title = request.title || current.title;
      if (typeof request.markdown === "string") {
        current.markdown = request.markdown;
        state.fullMarkdown.set(current.id, request.markdown);
      }
      if (request.metadata) current.metadata = { ...current.metadata, ...request.metadata };
      if (request.verification) {
        current.verification = { ...current.verification, ...request.verification };
      }
      current.updatedAt = "刚刚更新";
      current.warnings = [];
      return {
        ...current,
        metadata: { ...current.metadata },
        verification: { ...current.verification },
      };
    },
    secret_create: (args) => {
      state.calls.push({ cmd: "secret_create", args });
      state.createSeq += 1;
      const seq = state.createSeq;
      const block = {
        v: 1,
        id: "sec_backend_" + seq,
        alg: "chacha20-poly1305",
        nonce: b64url("nonce-" + seq),
        ciphertext: b64url("cipher-" + args.plaintext + "-" + seq),
      };
      state.secrets.set(block.id, {
        plaintext: args.plaintext,
        block,
        payload: encodePayload(block),
      });
      return block;
    },
    secret_decrypt: (args) => {
      state.calls.push({ cmd: "secret_decrypt", args });
      const entry = state.secrets.get(args.block && args.block.id);
      if (!entry) throw "密钥库里没有这个秘密";
      return entry.plaintext;
    },
    secret_update: (args) => {
      state.calls.push({ cmd: "secret_update", args });
      const entry = state.secrets.get(args.block && args.block.id);
      if (!entry) throw "密钥库里没有这个秘密";
      state.updateSeq += 1;
      const block = {
        ...args.block,
        nonce: b64url("nonce-u" + state.updateSeq),
        ciphertext: b64url("cipher-" + args.plaintext + "-u" + state.updateSeq),
      };
      state.secrets.set(block.id, {
        plaintext: args.plaintext,
        block,
        payload: encodePayload(block),
      });
      return block;
    },
    secret_remove: (args) => {
      state.calls.push({ cmd: "secret_remove", args });
      state.secrets.delete(args.id);
      return null;
    },
    secret_prune: (args) => {
      state.calls.push({ cmd: "secret_prune", args });
      if (state.failPrune) throw "prune failed";
      if (state.keepPrune) return [];
      const ids = Array.isArray(args.ids) ? args.ids : [];
      const persisted = state.notes.map((entry) => entry.markdown || "");
      const cleared = [];
      for (const id of ids) {
        const entry = state.secrets.get(id);
        const stillReferenced = entry
          ? persisted.some((markdown) => markdown.includes("vein-secret:" + entry.payload))
          : false;
        if (!stillReferenced) {
          state.secrets.delete(id);
          cleared.push(id);
        }
      }
      return cleared;
    },
  };

  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" } },
    transformCallback: (callback) => {
      state.callbackSeq += 1;
      const id = state.callbackSeq;
      state.callbacks.set(id, callback);
      return id;
    },
    invoke: async (cmd, args) => {
      const handler = handlers[cmd];
      if (!handler) return null;
      return handler(args || {});
    },
  };
  window.isTauri = true;
})();
