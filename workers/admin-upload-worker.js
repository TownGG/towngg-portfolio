/* TownGG Portfolio v2.05
   Cloudflare Worker backend for the hidden Admin System.

   Required Cloudflare Worker environment variables:
   - GITHUB_TOKEN: fine-grained GitHub token with Contents read/write access to TownGG/towngg-portfolio
   - ADMIN_UPLOAD_SECRET: admin key used by /admin-upload.html
   - GITHUB_OWNER: TownGG
   - GITHUB_REPO: towngg-portfolio
   - GITHUB_BRANCH: main

   Optional Community Ops variables:
   - OPENAI_API_KEY: enables AI reply drafting
   - OPENAI_MODEL: optional model override for reply drafting
   - REDDIT_CLIENT_ID, REDDIT_CLIENT_SECRET, REDDIT_REFRESH_TOKEN, REDDIT_USER_AGENT: enables Reddit one-click replies
   - NEXUS_GRAPHQL_TOKEN: enables Nexus GraphQL comment replies when commentThreadId is known
 */

const DEFAULT_OWNER = "TownGG";
const DEFAULT_REPO = "towngg-portfolio";
const DEFAULT_BRANCH = "main";
const IMAGE_DIR = "assets/images/gallery-all-compressed";
const FEATURED_IMAGE_DIR = "assets/images/gallery-featured-compressed";
const CONCEPT_DATA_PATH = "assets/data/gallery-concept-art.json";
const SCREENSHOT_DATA_PATH = "assets/data/gallery-screenshots.json";
const SITE_DATA_PATH = "assets/js/site-data.js";
const VERSION_DATA_PATH = "assets/data/site-version.json";
const COMMUNITY_DATA_PATH = "assets/data/admin-community-messages.json";
const MAX_FILES = 20;
const MAX_BASE64_CHARS = 16 * 1024 * 1024;
const VALID_TYPES = ["concept", "screenshots", "featured"];
const VALID_COMMUNITY_PLATFORMS = ["reddit", "nexus"];
const MESSAGE_BOARD_DISCUSSION_TERM = "/message-board.html";
const MESSAGE_BOARD_DISCUSSION_TITLE_RE = /message[-\s]?board/i;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Admin-Key, X-Ppt-Owner, X-Ppt-Id, X-Ppt-Upload-Id, X-Ppt-Part, X-Ppt-Bridge-Token",
  "Access-Control-Max-Age": "86400"
};

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);
    const isAuthCheck = url.pathname.endsWith("/api/admin/auth-check");
    const isGalleryUpload = url.pathname.endsWith("/api/admin/gallery-upload");
    const isGalleryList = url.pathname.endsWith("/api/admin/gallery-list");
    const isGalleryDelete = url.pathname.endsWith("/api/admin/gallery-delete");
    const isCommunityList = url.pathname.endsWith("/api/admin/community-list");
    const isCommunitySave = url.pathname.endsWith("/api/admin/community-save");
    const isCommunityDelete = url.pathname.endsWith("/api/admin/community-delete");
    const isCommunityDraft = url.pathname.endsWith("/api/admin/community-draft");
    const isCommunityRedditReply = url.pathname.endsWith("/api/admin/community-reddit-reply");
    const isCommunityNexusReply = url.pathname.endsWith("/api/admin/community-nexus-reply");
    const isMessageBoardList = url.pathname.endsWith("/api/admin/message-board-list");
    const isMessageBoardDelete = url.pathname.endsWith("/api/admin/message-board-delete");
    const isPptHealth = url.pathname.endsWith("/api/admin/ppt-health");
    const isPptSubmit = url.pathname.endsWith("/api/admin/ppt-submit");
    const pptAction = ["init", "text", "part", "complete", "submit", "discard", "status", "list", "preview", "result", "result-link", "slide-image", "source-file"].find(action => url.pathname.endsWith("/api/admin/ppt-" + action));
    const isPptSource = url.pathname.endsWith("/api/admin/ppt-source");
    const isPptDownload = url.pathname.endsWith("/api/admin/ppt-download");
    const isPptSlide = url.pathname.endsWith("/api/admin/ppt-slide");
    const isPptAgent = url.pathname.endsWith("/api/admin/ppt-agent");
    const isPptBridgeEvents = url.pathname.endsWith("/api/admin/ppt-bridge-events");
    const isCommunityRoute = isCommunityList || isCommunitySave || isCommunityDelete || isCommunityDraft || isCommunityRedditReply || isCommunityNexusReply;
    const isMessageBoardRoute = isMessageBoardList || isMessageBoardDelete;

    if (!((request.method === "POST" && (isAuthCheck || isGalleryUpload || isGalleryList || isGalleryDelete || isCommunityRoute || isMessageBoardRoute || isPptHealth || isPptSubmit || pptAction || isPptAgent || isPptBridgeEvents)) || (request.method === "GET" && (isPptSource || isPptDownload || isPptSlide || isPptBridgeEvents)))) {
      return jsonResponse({ success: false, error: "Not found" }, 404);
    }

    try {
      if (isPptBridgeEvents) return await handlePptBridgeEvents(request, env);
      if (isPptSource) return await handlePptSource(request, env);
      if (isPptDownload) return await handlePptDownload(request, env);
      if (isPptSlide) return await handlePptSlide(request, env);
      if (isPptAgent) return await handlePptAgent(request, env, ctx);
      const browserOwner = request.headers.get("X-Ppt-Owner");
      if (browserOwner && (isPptHealth || (pptAction && pptAction !== "list"))) {
        if (!/^[0-9a-f]{64}$/.test(browserOwner)) return pptError("设备凭证无效", 401);
        if (isPptHealth) return jsonResponse({ success: true, r2Configured: Boolean(env.PPT_FILES), gallerySupported: Boolean(env.PPT_FILES && env.IMAGES) });
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(browserOwner)));
        const ownerHash = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
        return await handlePptStorage(request, env, pptAction, ownerHash);
      }
      assertEnv(env);
      authorize(request, env);

      if (isPptHealth) {
        return jsonResponse({ success: true, configured: Boolean(env.GMAIL_CLIENT_ID && env.GMAIL_CLIENT_SECRET && env.GMAIL_REFRESH_TOKEN), r2Configured: Boolean(env.PPT_FILES), gallerySupported: Boolean(env.PPT_FILES && env.IMAGES) });
      }
      if (pptAction) return await handlePptStorage(request, env, pptAction);
      if (isPptSubmit) {
        return await handlePptIntake(request, env);
      }

      if (isAuthCheck) {
        return jsonResponse({ success: true, authenticated: true });
      }

      const config = getConfig(env);

      if (isMessageBoardList) {
        const result = await listMessageBoardComments(config, env);
        return jsonResponse({ success: true, ...result });
      }

      if (isGalleryList) {
        const result = await listGalleryImages(config);
        return jsonResponse({ success: true, ...result });
      }

      if (isCommunityList) {
        const result = await listCommunityMessages(config);
        return jsonResponse({ success: true, ...result });
      }

      const payload = await request.json();

      if (isMessageBoardDelete) {
        const result = await deleteMessageBoardComment(config, payload);
        return jsonResponse({ success: true, ...result });
      }

      if (isCommunitySave) {
        const result = await saveCommunityMessage(config, payload);
        return jsonResponse({ success: true, ...result });
      }

      if (isCommunityDelete) {
        const result = await deleteCommunityMessage(config, payload);
        return jsonResponse({ success: true, ...result });
      }

      if (isCommunityDraft) {
        const result = await draftCommunityReply(config, env, payload);
        return jsonResponse({ success: true, ...result });
      }

      if (isCommunityRedditReply) {
        const result = await sendRedditReply(config, env, payload);
        return jsonResponse({ success: true, ...result });
      }

      if (isCommunityNexusReply) {
        const result = await sendNexusReply(config, env, payload);
        return jsonResponse({ success: true, ...result });
      }

      if (isGalleryDelete) {
        validateDeletePayload(payload);
        const result = await deleteGalleryImage(config, payload);
        return jsonResponse({ success: true, ...result });
      }

      validatePayload(payload);
      const result = await commitGalleryUpload(config, payload);

      return jsonResponse({ success: true, ...result });
    } catch (error) {
      return jsonResponse({ success: false, error: error.message || "Request failed" }, error.status || 500);
    }
  }
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

function assertEnv(env) {
  const required = ["GITHUB_TOKEN", "ADMIN_UPLOAD_SECRET"];
  for (const key of required) {
    if (!env[key]) {
      const error = new Error(`Missing Worker environment variable: ${key}`);
      error.status = 500;
      throw error;
    }
  }
}

function authorize(request, env) {
  const received = request.headers.get("X-Admin-Key") || "";
  if (!received || received !== env.ADMIN_UPLOAD_SECRET) {
    const error = new Error("Unauthorized");
    error.status = 401;
    throw error;
  }
}

function getConfig(env) {
  return {
    token: env.GITHUB_TOKEN,
    owner: env.GITHUB_OWNER || DEFAULT_OWNER,
    repo: env.GITHUB_REPO || DEFAULT_REPO,
    branch: env.GITHUB_BRANCH || DEFAULT_BRANCH
  };
}

function dataPathForType(type) {
  if (type === "concept") return CONCEPT_DATA_PATH;
  if (type === "screenshots") return SCREENSHOT_DATA_PATH;
  return "";
}

function imageDirForType(type) {
  return type === "featured" ? FEATURED_IMAGE_DIR : IMAGE_DIR;
}

function displayType(type) {
  if (type === "featured") return "Homepage Featured";
  return type === "concept" ? "Concept Art" : "In-Game Screenshots";
}

function validateType(type, message = "Invalid type") {
  if (!VALID_TYPES.includes(type)) {
    const error = new Error(message);
    error.status = 400;
    throw error;
  }
}

function validatePayload(payload) {
  if (!payload || typeof payload !== "object") {
    const error = new Error("Invalid request payload");
    error.status = 400;
    throw error;
  }

  validateType(payload.type, "Invalid upload type");

  if (!Array.isArray(payload.files) || payload.files.length === 0) {
    const error = new Error("No files provided");
    error.status = 400;
    throw error;
  }

  if (payload.files.length > MAX_FILES) {
    const error = new Error(`Too many files. Max ${MAX_FILES} files per upload.`);
    error.status = 400;
    throw error;
  }

  for (const file of payload.files) {
    if (!file || typeof file !== "object") {
      const error = new Error("Invalid file entry");
      error.status = 400;
      throw error;
    }

    if (!isSafeJpegName(file.filename)) {
      const error = new Error(`Invalid filename: ${file.filename}`);
      error.status = 400;
      throw error;
    }

    if (file.mime !== "image/jpeg") {
      const error = new Error(`Unsupported output mime type: ${file.mime}`);
      error.status = 400;
      throw error;
    }

    if (!file.base64 || typeof file.base64 !== "string") {
      const error = new Error(`Missing base64 data for ${file.filename}`);
      error.status = 400;
      throw error;
    }

    if (file.base64.length > MAX_BASE64_CHARS) {
      const error = new Error(`File too large: ${file.filename}`);
      error.status = 400;
      throw error;
    }
  }
}

function validateDeletePayload(payload) {
  if (!payload || typeof payload !== "object") {
    const error = new Error("Invalid delete payload");
    error.status = 400;
    throw error;
  }

  validateType(payload.type, "Invalid delete type");

  const imagePath = normalizeImagePath(payload.image);
  if (!isManagedImagePath(imagePath)) {
    const error = new Error("Image path is not managed by the gallery uploader.");
    error.status = 400;
    throw error;
  }
}

function isSafeJpegName(name) {
  return /^[a-z0-9][a-z0-9_-]*\.jpg$/.test(String(name || ""));
}

function normalizeImagePath(image) {
  return String(image || "").trim().replace(/^\.\//, "");
}

function isManagedImagePath(path) {
  const isKnownDir = path.startsWith(`${IMAGE_DIR}/`) || path.startsWith(`${FEATURED_IMAGE_DIR}/`);
  return isKnownDir && /^[a-z0-9_\-/]+\.(jpg|jpeg|png|webp)$/i.test(path);
}

function imageFilename(path) {
  return String(path || "").split("/").pop() || path;
}

async function listGalleryImages(config) {
  const concept = await readJsonFile(config, CONCEPT_DATA_PATH, config.branch, []);
  const screenshots = await readJsonFile(config, SCREENSHOT_DATA_PATH, config.branch, []);
  const siteDataText = await readTextFile(config, SITE_DATA_PATH, config.branch, "");
  const featured = extractFeaturedArtworks(siteDataText);

  return {
    images: [
      ...normalizeGalleryEntries(featured, "featured"),
      ...normalizeGalleryEntries(concept, "concept"),
      ...normalizeGalleryEntries(screenshots, "screenshots")
    ],
    counts: {
      featured: featured.length,
      concept: concept.length,
      screenshots: screenshots.length,
      total: featured.length + concept.length + screenshots.length
    }
  };
}

function normalizeGalleryEntries(entries, type) {
  return (Array.isArray(entries) ? entries : []).map((entry, index) => {
    const image = String(entry.image || "");
    const path = normalizeImagePath(image);
    return {
      id: `${type}-${index}-${imageFilename(path)}`,
      type,
      typeLabel: displayType(type),
      image,
      path,
      filename: imageFilename(path),
      alt: String(entry.alt || "")
    };
  });
}

async function listCommunityMessages(config) {
  const messages = await readJsonFileSafe(config, COMMUNITY_DATA_PATH, config.branch, []);
  return { messages: normalizeCommunityMessages(messages) };
}

async function saveCommunityMessage(config, payload) {
  validateCommunityPayload(payload);
  const current = await readJsonFileSafe(config, COMMUNITY_DATA_PATH, config.branch, []);
  const messages = normalizeCommunityMessages(current);
  const now = new Date().toISOString();
  const id = String(payload.id || "").trim() || `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const existing = messages.find((item) => item.id === id);
  const message = normalizeCommunityMessage({
    ...(existing || {}),
    ...payload,
    id,
    platform: payload.platform,
    originalContent: payload.originalContent,
    replyStatus: payload.replyStatus || existing?.replyStatus || (payload.replyDraft ? "drafted" : "new"),
    createdAt: existing?.createdAt || now,
    updatedAt: now
  });
  const next = [message, ...messages.filter((item) => item.id !== id)];
  await commitJsonFile(config, COMMUNITY_DATA_PATH, next, existing ? `Update community message ${id}` : `Add community message ${id}`);
  return { message, messages: normalizeCommunityMessages(next) };
}

async function deleteCommunityMessage(config, payload) {
  const id = String(payload?.id || "").trim();
  if (!id) {
    const error = new Error("Message id is required.");
    error.status = 400;
    throw error;
  }
  const current = await readJsonFileSafe(config, COMMUNITY_DATA_PATH, config.branch, []);
  const messages = normalizeCommunityMessages(current);
  const next = messages.filter((item) => item.id !== id);
  if (next.length === messages.length) {
    const error = new Error("Community message not found.");
    error.status = 404;
    throw error;
  }
  await commitJsonFile(config, COMMUNITY_DATA_PATH, next, `Delete community message ${id}`);
  return { deleted: id, messages: normalizeCommunityMessages(next) };
}

async function draftCommunityReply(config, env, payload) {
  const id = String(payload?.id || "").trim();
  const message = await findCommunityMessage(config, id);
  const generated = await generateCommunityDraft(env, message);
  const patch = {
    translatedContent: generated.translation,
    aiSummary: generated.summary,
    sentiment: generated.sentiment,
    category: generated.category,
    replyDraft: generated.reply,
    replyStatus: "drafted"
  };
  return updateCommunityMessage(config, id, patch, `Draft community reply ${id}`);
}

async function sendRedditReply(config, env, payload) {
  const id = String(payload?.id || "").trim();
  const message = await findCommunityMessage(config, id);
  if (message.platform !== "reddit") {
    const error = new Error("This message is not a Reddit message.");
    error.status = 400;
    throw error;
  }
  const text = String(payload?.text || message.replyDraft || "").trim();
  if (!text) {
    const error = new Error("Reply text is required.");
    error.status = 400;
    throw error;
  }
  const thingId = normalizeRedditThingId(message.externalMessageId || inferRedditThingId(message.sourceUrl));
  if (!thingId) {
    const error = new Error("Reddit comment ID is required. Use a full thing ID such as t1_xxxxx.");
    error.status = 400;
    throw error;
  }
  const result = await redditComment(env, thingId, text);
  return updateCommunityMessage(config, id, {
    replyDraft: text,
    replyStatus: "sent",
    repliedAt: new Date().toISOString(),
    platformReplyId: result?.id || result?.name || "",
    platformReplyUrl: result?.url || ""
  }, `Send Reddit reply ${id}`);
}

async function sendNexusReply(config, env, payload) {
  const id = String(payload?.id || "").trim();
  const message = await findCommunityMessage(config, id);
  if (message.platform !== "nexus") {
    const error = new Error("This message is not a Nexus message.");
    error.status = 400;
    throw error;
  }
  const text = String(payload?.text || message.replyDraft || "").trim();
  if (!text) {
    const error = new Error("Reply text is required.");
    error.status = 400;
    throw error;
  }
  if (!message.commentThreadId) {
    const error = new Error("Nexus commentThreadId is required for API replies. Use copy-and-open fallback for now.");
    error.status = 400;
    throw error;
  }
  const result = await nexusCreateComment(env, message.commentThreadId, text, message.externalMessageId || null);
  return updateCommunityMessage(config, id, {
    replyDraft: text,
    replyStatus: "sent",
    repliedAt: new Date().toISOString(),
    platformReplyId: result?.comment?.id || ""
  }, `Send Nexus reply ${id}`);
}

async function findCommunityMessage(config, id) {
  if (!id) {
    const error = new Error("Message id is required.");
    error.status = 400;
    throw error;
  }
  const current = await readJsonFileSafe(config, COMMUNITY_DATA_PATH, config.branch, []);
  const message = normalizeCommunityMessages(current).find((item) => item.id === id);
  if (!message) {
    const error = new Error("Community message not found.");
    error.status = 404;
    throw error;
  }
  return message;
}

async function updateCommunityMessage(config, id, patch, commitMessage) {
  const current = await readJsonFileSafe(config, COMMUNITY_DATA_PATH, config.branch, []);
  const messages = normalizeCommunityMessages(current);
  const index = messages.findIndex((item) => item.id === id);
  if (index === -1) {
    const error = new Error("Community message not found.");
    error.status = 404;
    throw error;
  }
  const updated = normalizeCommunityMessage({ ...messages[index], ...patch, updatedAt: new Date().toISOString() });
  const next = [...messages];
  next[index] = updated;
  await commitJsonFile(config, COMMUNITY_DATA_PATH, next, commitMessage || `Update community message ${id}`);
  return { message: updated, messages: normalizeCommunityMessages(next) };
}

function validateCommunityPayload(payload) {
  if (!payload || typeof payload !== "object") {
    const error = new Error("Invalid community message payload.");
    error.status = 400;
    throw error;
  }
  const platform = String(payload.platform || "").trim();
  if (!VALID_COMMUNITY_PLATFORMS.includes(platform)) {
    const error = new Error("Invalid community platform. Use reddit or nexus.");
    error.status = 400;
    throw error;
  }
  if (!String(payload.originalContent || "").trim()) {
    const error = new Error("Original content is required.");
    error.status = 400;
    throw error;
  }
}

function normalizeCommunityMessages(messages) {
  return (Array.isArray(messages) ? messages : [])
    .map(normalizeCommunityMessage)
    .sort((a, b) => new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0));
}

function normalizeCommunityMessage(message) {
  const platform = VALID_COMMUNITY_PLATFORMS.includes(message.platform) ? message.platform : "reddit";
  const now = new Date().toISOString();
  return {
    id: String(message.id || `msg_${Date.now()}`),
    platform,
    modName: String(message.modName || "").trim(),
    authorName: String(message.authorName || "").trim(),
    sourceUrl: String(message.sourceUrl || "").trim(),
    externalMessageId: platform === "reddit" ? normalizeRedditThingId(message.externalMessageId || inferRedditThingId(message.sourceUrl)) : String(message.externalMessageId || "").trim(),
    commentThreadId: String(message.commentThreadId || "").trim(),
    originalContent: String(message.originalContent || "").trim(),
    translatedContent: String(message.translatedContent || "").trim(),
    aiSummary: String(message.aiSummary || "").trim(),
    sentiment: String(message.sentiment || detectSentiment(message.originalContent || "")),
    category: String(message.category || detectCategory(message.originalContent || "")),
    replyDraft: String(message.replyDraft || "").trim(),
    replyStatus: String(message.replyStatus || "new"),
    repliedAt: String(message.repliedAt || ""),
    platformReplyId: String(message.platformReplyId || ""),
    platformReplyUrl: String(message.platformReplyUrl || ""),
    createdAt: String(message.createdAt || now),
    updatedAt: String(message.updatedAt || message.createdAt || now)
  };
}

function getAiProviderConfig(env) {
  const provider = String(env.AI_PROVIDER || "").trim().toLowerCase();
  const shouldUseDeepSeek = provider === "deepseek" || (!!env.DEEPSEEK_API_KEY && provider !== "openai");

  if (shouldUseDeepSeek) {
    const baseUrl = String(env.DEEPSEEK_BASE_URL || "https://api.deepseek.com").replace(/\/+$/, "");
    return {
      provider: "DeepSeek",
      apiKey: env.DEEPSEEK_API_KEY || "",
      endpoint: `${baseUrl}/chat/completions`,
      model: env.DEEPSEEK_MODEL || "deepseek-v4-flash",
      temperature: Number(env.DEEPSEEK_TEMPERATURE || 0.7)
    };
  }

  return {
    provider: "OpenAI",
    apiKey: env.OPENAI_API_KEY || "",
    endpoint: "https://api.openai.com/v1/chat/completions",
    model: env.OPENAI_MODEL || "gpt-4o-mini",
    temperature: Number(env.OPENAI_TEMPERATURE || 0.55)
  };
}

function parseAiDraftJson(raw) {
  const cleaned = String(raw || "")
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```$/i, "")
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch (error) {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start !== -1 && end !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw error;
  }
}

async function generateCommunityDraft(env, message) {
  const fallback = fallbackDraft(message);
  const aiConfig = getAiProviderConfig(env);
  if (!aiConfig.apiKey) return fallback;

  try {
    const system = "You are a friendly Starfield mod author assistant for TownGG Mod Studio. Draft safe, natural English replies. Never promise exact dates or guaranteed features. Keep replies concise. Return only valid JSON.";
    const user = [
      `Platform: ${message.platform}`,
      `Mod: ${message.modName || "Unknown"}`,
      `Author: ${message.authorName || "Unknown"}`,
      `Original message: ${message.originalContent}`,
      "Return JSON with keys: translation, summary, sentiment, category, reply. Categories: praise, bug_report, feature_request, install_question, ai_criticism, lore_discussion, general."
    ].join("\n");

    const response = await fetch(aiConfig.endpoint, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${aiConfig.apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: aiConfig.model,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: system },
          { role: "user", content: user }
        ],
        temperature: aiConfig.temperature
      })
    });

    const data = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(data?.error?.message || `${aiConfig.provider} API failed with HTTP ${response.status}.`);
    }

    const raw = data?.choices?.[0]?.message?.content || "";
    const parsed = parseAiDraftJson(raw);

    return {
      translation: String(parsed.translation || fallback.translation || ""),
      summary: String(parsed.summary || fallback.summary || ""),
      sentiment: String(parsed.sentiment || fallback.sentiment || "neutral"),
      category: String(parsed.category || fallback.category || "general"),
      reply: String(parsed.reply || fallback.reply || "")
    };
  } catch (error) {
    return {
      ...fallback,
      summary: `${fallback.summary}\n\n${aiConfig.provider} API fallback used: ${error.message}`
    };
  }
}

function fallbackDraft(message) {
  const category = detectCategory(message.originalContent);
  const sentiment = detectSentiment(message.originalContent);
  const modName = message.modName || "the mod";
  let reply = "Thanks for the feedback! I really appreciate you checking it out. I’ll keep this in mind while improving future versions.";

  if (category === "praise") {
    reply = `Thank you! I really appreciate it. I’m glad you’re enjoying ${modName}, and feedback like this helps a lot.`;
  } else if (category === "feature_request") {
    reply = "That’s a good suggestion. I can’t promise it for a specific update, but it could definitely be a good direction for a future variant or patch.";
  } else if (category === "bug_report") {
    reply = "Thanks for reporting this. Could you share a bit more detail about your platform, load order, and what happened in-game? That would help me narrow it down.";
  } else if (category === "install_question") {
    reply = "Thanks for asking. Please make sure the mod is enabled in your load order and that any required main file is installed. If it still doesn’t work, let me know your platform and install method.";
  } else if (category === "ai_criticism") {
    reply = "I understand the concern. The final in-game assets are not just raw AI output — I do additional editing, material work, integration, and in-game testing to make sure they function properly as Starfield mods.";
  } else if (category === "lore_discussion") {
    reply = "I love seeing people connect with the lore side of this. Cassilia and the Unity / Starborn direction are definitely something I want to keep exploring.";
  }

  return {
    translation: "Fallback translation not available. Add OPENAI_API_KEY to enable full Chinese translation.",
    summary: `Detected as ${category}. Suggested safe reply generated without making hard promises.`,
    sentiment,
    category,
    reply
  };
}

function detectCategory(text) {
  const value = String(text || "").toLowerCase();
  if (/bug|broken|crash|error|not work|doesn't work|purple|missing/.test(value)) return "bug_report";
  if (/install|load order|where|how do i|can't find|craft|location/.test(value)) return "install_question";
  if (/ai|generated|stolen|asset|lazy/.test(value)) return "ai_criticism";
  if (/lore|story|cassilia|starborn|unity|background/.test(value)) return "lore_discussion";
  if (/could you|would love|wish|add|smaller|bigger|version|variant|finisher/.test(value)) return "feature_request";
  if (/great|awesome|beautiful|cool|love|brilliant|amazing|nice/.test(value)) return "praise";
  return "general";
}

function detectSentiment(text) {
  const value = String(text || "").toLowerCase();
  if (/broken|bad|hate|trash|stolen|lazy|doesn't work|not work/.test(value)) return "negative";
  if (/ai|generated|controvers|stolen/.test(value)) return "controversial";
  if (/great|awesome|beautiful|cool|love|brilliant|amazing|nice/.test(value)) return "positive";
  return "neutral";
}

function normalizeRedditThingId(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (/^t[13]_[a-z0-9]+$/i.test(text)) return text.toLowerCase();
  if (/^[a-z0-9]{5,12}$/i.test(text)) return `t1_${text.toLowerCase()}`;
  return text;
}

function inferRedditThingId(sourceUrl) {
  const text = String(sourceUrl || "");
  const match = text.match(/\/comments\/[^/]+\/[^/]*\/([a-z0-9]+)/i);
  return match ? `t1_${match[1].toLowerCase()}` : "";
}

async function redditComment(env, thingId, text) {
  const required = ["REDDIT_CLIENT_ID", "REDDIT_CLIENT_SECRET", "REDDIT_REFRESH_TOKEN"];
  for (const key of required) {
    if (!env[key]) {
      const error = new Error(`Missing Reddit environment variable: ${key}`);
      error.status = 501;
      throw error;
    }
  }

  const tokenResponse = await fetch("https://www.reddit.com/api/v1/access_token", {
    method: "POST",
    headers: {
      "Authorization": `Basic ${btoa(`${env.REDDIT_CLIENT_ID}:${env.REDDIT_CLIENT_SECRET}`)}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": env.REDDIT_USER_AGENT || "TownGGCommunityOps/1.0"
    },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: env.REDDIT_REFRESH_TOKEN })
  });
  const tokenData = await tokenResponse.json().catch(() => null);
  if (!tokenResponse.ok || !tokenData?.access_token) {
    const error = new Error(tokenData?.message || `Reddit OAuth failed with HTTP ${tokenResponse.status}.`);
    error.status = tokenResponse.status || 500;
    throw error;
  }

  const replyResponse = await fetch("https://oauth.reddit.com/api/comment", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${tokenData.access_token}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": env.REDDIT_USER_AGENT || "TownGGCommunityOps/1.0"
    },
    body: new URLSearchParams({ api_type: "json", thing_id: thingId, text })
  });
  const replyData = await replyResponse.json().catch(() => null);
  const redditErrors = replyData?.json?.errors || [];
  if (!replyResponse.ok || redditErrors.length) {
    const detail = redditErrors.length ? redditErrors.map((item) => item.join(": ")).join("; ") : replyData?.message;
    const error = new Error(detail || `Reddit reply failed with HTTP ${replyResponse.status}.`);
    error.status = replyResponse.status || 500;
    throw error;
  }
  return replyData?.json?.data || replyData || {};
}

async function nexusCreateComment(env, commentThreadId, body, replyToId) {
  const token = env.NEXUS_GRAPHQL_TOKEN || env.NEXUS_API_TOKEN || "";
  if (!token) {
    const error = new Error("Missing NEXUS_GRAPHQL_TOKEN. Use copy-and-open fallback until Nexus API access is configured.");
    error.status = 501;
    throw error;
  }

  const response = await fetch(env.NEXUS_GRAPHQL_ENDPOINT || "https://api.nexusmods.com/v2/graphql", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "TownGGCommunityOps/1.0"
    },
    body: JSON.stringify({
      query: `mutation createComment($commentThreadId: ID!, $body: String!, $replyToId: ID) { createComment(commentThreadId: $commentThreadId, body: $body, replyToId: $replyToId) { comment { id body createdAt } } }`,
      variables: { commentThreadId: String(commentThreadId), body, replyToId: replyToId ? String(replyToId) : null }
    })
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || data?.errors?.length) {
    const detail = data?.errors?.map((item) => item.message).join("; ");
    const error = new Error(detail || `Nexus GraphQL reply failed with HTTP ${response.status}.`);
    error.status = response.status || 500;
    throw error;
  }
  return data?.data?.createComment || {};
}

async function commitGalleryUpload(config, payload) {
  if (payload.type === "featured") {
    return commitFeaturedUpload(config, payload);
  }

  const dataPath = dataPathForType(payload.type);
  const imageDir = imageDirForType(payload.type);
  const uploaded = [];
  const treeItems = [];

  const ref = await github(config, `/git/ref/heads/${config.branch}`);
  const parentSha = ref.object.sha;
  const parentCommit = await github(config, `/git/commits/${parentSha}`);
  const baseTreeSha = parentCommit.tree.sha;

  const latestGalleryData = await readJsonFile(config, dataPath, config.branch, []);
  const latestVersionData = await readJsonFile(config, VERSION_DATA_PATH, config.branch, {});

  for (const file of payload.files) {
    const uniqueName = await makeUniqueFilename(config, file.filename, config.branch, imageDir);
    const imagePath = `${imageDir}/${uniqueName}`;
    const imageBlob = await github(config, "/git/blobs", {
      method: "POST",
      body: {
        content: file.base64,
        encoding: "base64"
      }
    });

    treeItems.push({ path: imagePath, mode: "100644", type: "blob", sha: imageBlob.sha });
    uploaded.push({ path: imagePath, image: `./${imagePath}`, alt: normalizeAlt(file.alt, payload.type) });
  }

  const newEntries = uploaded.map((item) => ({ image: item.image, alt: item.alt }));
  const updatedGalleryData = [...newEntries, ...latestGalleryData];
  const updatedVersionData = nextVersionData(latestVersionData);

  const galleryBlob = await github(config, "/git/blobs", {
    method: "POST",
    body: { content: JSON.stringify(updatedGalleryData, null, 2) + "\n", encoding: "utf-8" }
  });

  const versionBlob = await github(config, "/git/blobs", {
    method: "POST",
    body: { content: JSON.stringify(updatedVersionData, null, 2) + "\n", encoding: "utf-8" }
  });

  treeItems.push({ path: dataPath, mode: "100644", type: "blob", sha: galleryBlob.sha });
  treeItems.push({ path: VERSION_DATA_PATH, mode: "100644", type: "blob", sha: versionBlob.sha });

  const commit = await createCommitFromTree(config, baseTreeSha, treeItems, parentSha, payload.type === "concept" ? "Add concept art uploads" : "Add in-game screenshot uploads");

  return {
    commitSha: commit.sha,
    version: updatedVersionData.version,
    updatedDataFile: dataPath,
    uploaded
  };
}

async function commitFeaturedUpload(config, payload) {
  const uploaded = [];
  const treeItems = [];
  const ref = await github(config, `/git/ref/heads/${config.branch}`);
  const parentSha = ref.object.sha;
  const parentCommit = await github(config, `/git/commits/${parentSha}`);
  const baseTreeSha = parentCommit.tree.sha;

  const latestSiteDataText = await readTextFile(config, SITE_DATA_PATH, config.branch, "");
  const latestFeatured = extractFeaturedArtworks(latestSiteDataText);
  const latestVersionData = await readJsonFile(config, VERSION_DATA_PATH, config.branch, {});

  for (const file of payload.files) {
    const uniqueName = await makeUniqueFilename(config, file.filename, config.branch, FEATURED_IMAGE_DIR);
    const imagePath = `${FEATURED_IMAGE_DIR}/${uniqueName}`;
    const imageBlob = await github(config, "/git/blobs", {
      method: "POST",
      body: { content: file.base64, encoding: "base64" }
    });

    treeItems.push({ path: imagePath, mode: "100644", type: "blob", sha: imageBlob.sha });
    uploaded.push({ path: imagePath, image: `./${imagePath}`, alt: normalizeAlt(file.alt, payload.type) });
  }

  const updatedFeatured = [...uploaded.map(({ image, alt }) => ({ image, alt })), ...latestFeatured];
  const updatedSiteDataText = replaceFeaturedArtworks(latestSiteDataText, updatedFeatured);
  const updatedVersionData = nextVersionData(latestVersionData);

  const siteDataBlob = await github(config, "/git/blobs", {
    method: "POST",
    body: { content: updatedSiteDataText, encoding: "utf-8" }
  });

  const versionBlob = await github(config, "/git/blobs", {
    method: "POST",
    body: { content: JSON.stringify(updatedVersionData, null, 2) + "\n", encoding: "utf-8" }
  });

  treeItems.push({ path: SITE_DATA_PATH, mode: "100644", type: "blob", sha: siteDataBlob.sha });
  treeItems.push({ path: VERSION_DATA_PATH, mode: "100644", type: "blob", sha: versionBlob.sha });

  const commit = await createCommitFromTree(config, baseTreeSha, treeItems, parentSha, "Add homepage featured image uploads");

  return {
    commitSha: commit.sha,
    version: updatedVersionData.version,
    updatedDataFile: SITE_DATA_PATH,
    uploaded
  };
}

async function deleteGalleryImage(config, payload) {
  if (payload.type === "featured") {
    return deleteFeaturedImage(config, payload);
  }

  const type = payload.type;
  const dataPath = dataPathForType(type);
  const imagePath = normalizeImagePath(payload.image);
  const imageRef = imagePath.startsWith("./") ? imagePath : `./${imagePath}`;

  const ref = await github(config, `/git/ref/heads/${config.branch}`);
  const parentSha = ref.object.sha;
  const parentCommit = await github(config, `/git/commits/${parentSha}`);
  const baseTreeSha = parentCommit.tree.sha;

  const latestGalleryData = await readJsonFile(config, dataPath, config.branch, []);
  const latestVersionData = await readJsonFile(config, VERSION_DATA_PATH, config.branch, {});
  const beforeCount = latestGalleryData.length;
  const updatedGalleryData = latestGalleryData.filter((entry) => normalizeImagePath(entry.image) !== imagePath);

  if (updatedGalleryData.length === beforeCount) {
    const error = new Error("Gallery record was not found.");
    error.status = 404;
    throw error;
  }

  const galleryBlob = await github(config, "/git/blobs", {
    method: "POST",
    body: { content: JSON.stringify(updatedGalleryData, null, 2) + "\n", encoding: "utf-8" }
  });

  const updatedVersionData = nextVersionData(latestVersionData);
  const versionBlob = await github(config, "/git/blobs", {
    method: "POST",
    body: { content: JSON.stringify(updatedVersionData, null, 2) + "\n", encoding: "utf-8" }
  });

  const commit = await createCommitFromTree(config, baseTreeSha, [
    { path: imagePath, mode: "100644", type: "blob", sha: null },
    { path: dataPath, mode: "100644", type: "blob", sha: galleryBlob.sha },
    { path: VERSION_DATA_PATH, mode: "100644", type: "blob", sha: versionBlob.sha }
  ], parentSha, type === "concept" ? `Delete concept art ${imageFilename(imagePath)}` : `Delete screenshot ${imageFilename(imagePath)}`);

  return {
    commitSha: commit.sha,
    version: updatedVersionData.version,
    deleted: { type, image: imageRef, path: imagePath },
    updatedDataFile: dataPath
  };
}

async function deleteFeaturedImage(config, payload) {
  const imagePath = normalizeImagePath(payload.image);
  const imageRef = imagePath.startsWith("./") ? imagePath : `./${imagePath}`;

  const ref = await github(config, `/git/ref/heads/${config.branch}`);
  const parentSha = ref.object.sha;
  const parentCommit = await github(config, `/git/commits/${parentSha}`);
  const baseTreeSha = parentCommit.tree.sha;

  const latestSiteDataText = await readTextFile(config, SITE_DATA_PATH, config.branch, "");
  const latestFeatured = extractFeaturedArtworks(latestSiteDataText);
  const latestVersionData = await readJsonFile(config, VERSION_DATA_PATH, config.branch, {});
  const beforeCount = latestFeatured.length;
  const updatedFeatured = latestFeatured.filter((entry) => normalizeImagePath(entry.image) !== imagePath);

  if (updatedFeatured.length === beforeCount) {
    const error = new Error("Featured image record was not found.");
    error.status = 404;
    throw error;
  }

  const updatedSiteDataText = replaceFeaturedArtworks(latestSiteDataText, updatedFeatured);
  const updatedVersionData = nextVersionData(latestVersionData);

  const siteDataBlob = await github(config, "/git/blobs", {
    method: "POST",
    body: { content: updatedSiteDataText, encoding: "utf-8" }
  });

  const versionBlob = await github(config, "/git/blobs", {
    method: "POST",
    body: { content: JSON.stringify(updatedVersionData, null, 2) + "\n", encoding: "utf-8" }
  });

  const commit = await createCommitFromTree(config, baseTreeSha, [
    { path: imagePath, mode: "100644", type: "blob", sha: null },
    { path: SITE_DATA_PATH, mode: "100644", type: "blob", sha: siteDataBlob.sha },
    { path: VERSION_DATA_PATH, mode: "100644", type: "blob", sha: versionBlob.sha }
  ], parentSha, `Delete homepage featured image ${imageFilename(imagePath)}`);

  return {
    commitSha: commit.sha,
    version: updatedVersionData.version,
    deleted: { type: "featured", image: imageRef, path: imagePath },
    updatedDataFile: SITE_DATA_PATH
  };
}

function extractFeaturedArtworks(siteDataText) {
  const match = String(siteDataText || "").match(/featuredArtworks:\s*\[([\s\S]*?)\]\s*,\s*artworks:/);
  if (!match) return [];
  const block = match[1];
  const entries = [];
  const itemPattern = /\{\s*image:\s*(["'])(.*?)\1\s*,\s*alt:\s*(["'])(.*?)\3\s*\}/g;
  let item;
  while ((item = itemPattern.exec(block))) {
    entries.push({ image: item[2], alt: item[4] });
  }
  return entries;
}

function replaceFeaturedArtworks(siteDataText, entries) {
  const formatted = JSON.stringify(entries, null, 4)
    .replace(/"image"/g, "image")
    .replace(/"alt"/g, "alt")
    .split("\n")
    .map((line, index) => index === 0 ? line : `  ${line}`)
    .join("\n");

  const replacement = `featuredArtworks: ${formatted},\n  artworks:`;
  const updated = String(siteDataText || "").replace(/featuredArtworks:\s*\[[\s\S]*?\]\s*,\s*artworks:/, replacement);
  if (updated === siteDataText) {
    const error = new Error("Unable to update featuredArtworks in site-data.js.");
    error.status = 500;
    throw error;
  }
  return updated;
}

async function createCommitFromTree(config, baseTreeSha, treeItems, parentSha, message) {
  const tree = await github(config, "/git/trees", {
    method: "POST",
    body: { base_tree: baseTreeSha, tree: treeItems }
  });

  const commit = await github(config, "/git/commits", {
    method: "POST",
    body: { message, tree: tree.sha, parents: [parentSha] }
  });

  await github(config, `/git/refs/heads/${config.branch}`, {
    method: "PATCH",
    body: { sha: commit.sha, force: false }
  });

  return commit;
}

async function commitJsonFile(config, path, data, message) {
  const ref = await github(config, `/git/ref/heads/${config.branch}`);
  const parentSha = ref.object.sha;
  const parentCommit = await github(config, `/git/commits/${parentSha}`);
  const baseTreeSha = parentCommit.tree.sha;
  const blob = await github(config, "/git/blobs", {
    method: "POST",
    body: { content: JSON.stringify(data, null, 2) + "\n", encoding: "utf-8" }
  });
  const commit = await createCommitFromTree(config, baseTreeSha, [
    { path, mode: "100644", type: "blob", sha: blob.sha }
  ], parentSha, message);
  return commit;
}

function normalizeAlt(alt, type) {
  if (type === "featured") return String(alt || "TownGG homepage featured artwork").trim().slice(0, 180) || "TownGG homepage featured artwork";
  const fallback = type === "concept" ? "TownGG concept artwork" : "TownGG in-game screenshot";
  return String(alt || fallback).trim().slice(0, 180) || fallback;
}

function nextVersionData(current) {
  const currentVersion = String(current.version || "v2.04.01-preview");
  const match = currentVersion.match(/^v(\d+)\.(\d+)\.(\d+)(.*)$/);
  let nextVersion = "v2.04.02-preview";

  if (match) {
    const major = Number(match[1]);
    const minor = Number(match[2]);
    const patch = Number(match[3]) + 1;
    const suffix = match[4] || "-preview";
    nextVersion = `v${major}.${String(minor).padStart(2, "0")}.${String(patch).padStart(2, "0")}${suffix}`;
  }

  return {
    version: nextVersion,
    label: `${nextVersion.replace("-preview", " Preview")}`,
    status: "preview",
    updatedAt: new Date().toISOString()
  };
}

async function makeUniqueFilename(config, filename, branch, imageDir = IMAGE_DIR) {
  const dotIndex = filename.lastIndexOf(".");
  const base = filename.slice(0, dotIndex);
  const ext = filename.slice(dotIndex);
  let candidate = filename;
  let counter = 1;

  while (await fileExists(config, `${imageDir}/${candidate}`, branch)) {
    counter += 1;
    candidate = `${base}_${String(counter).padStart(2, "0")}${ext}`;
  }

  return candidate;
}

async function fileExists(config, path, branch) {
  const url = `/contents/${encodeURIComponentPath(path)}?ref=${encodeURIComponent(branch)}`;
  try {
    await github(config, url);
    return true;
  } catch (error) {
    if (error.status === 404) return false;
    throw error;
  }
}

async function readJsonFile(config, path, branch, fallback) {
  const text = await readTextFile(config, path, branch, "");
  if (!text) return fallback;
  return JSON.parse(text);
}

async function readJsonFileSafe(config, path, branch, fallback) {
  try {
    return await readJsonFile(config, path, branch, fallback);
  } catch (error) {
    if (error.status === 404) return fallback;
    throw error;
  }
}

async function readTextFile(config, path, branch, fallback) {
  const file = await github(config, `/contents/${encodeURIComponentPath(path)}?ref=${encodeURIComponent(branch)}`);
  if (!file || !file.content) return fallback;
  return decodeBase64Utf8(file.content.replace(/\n/g, ""));
}

async function github(config, path, options = {}) {
  const method = options.method || "GET";
  const endpoint = path.startsWith("/") ? path : `/${path}`;
  const response = await fetch(`https://api.github.com/repos/${config.owner}/${config.repo}${endpoint}`, {
    method,
    headers: {
      "Accept": "application/vnd.github+json",
      "Authorization": `Bearer ${config.token}`,
      "Content-Type": "application/json",
      "User-Agent": "TownGG-Portfolio-Admin-Uploader",
      "X-GitHub-Api-Version": "2022-11-28"
    },
    body: options.body ? JSON.stringify(options.body) : undefined
  });

  const text = await response.text();
  const data = text ? JSON.parse(text) : null;

  if (!response.ok) {
    const error = new Error(data?.message || `GitHub API error: ${response.status}`);
    error.status = response.status;
    error.data = data;
    throw error;
  }

  return data;
}

function encodeURIComponentPath(path) {
  return String(path).split("/").map(encodeURIComponent).join("/");
}

function decodeBase64Utf8(base64) {
  const binary = atob(base64);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

async function githubGraphQL(config, query, variables = {}) {
  const response = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      "Accept": "application/vnd.github+json",
      "Authorization": `Bearer ${config.token}`,
      "Content-Type": "application/json",
      "User-Agent": "TownGG-Message-Board-Moderation"
    },
    body: JSON.stringify({ query, variables })
  });

  const data = await response.json().catch(() => null);
  if (!response.ok || data?.errors?.length) {
    const detail = data?.errors?.map((item) => item.message).join("; ");
    const error = new Error(detail || `GitHub GraphQL failed with HTTP ${response.status}.`);
    error.status = response.status || 500;
    throw error;
  }

  return data.data;
}

async function resolveMessageBoardDiscussion(config, env) {
  const configuredNumber = Number(env.MESSAGE_BOARD_DISCUSSION_NUMBER || 0);

  if (configuredNumber > 0) {
    const data = await githubGraphQL(config, `
      query MessageBoardDiscussionByNumber($owner: String!, $repo: String!, $number: Int!) {
        repository(owner: $owner, name: $repo) {
          discussion(number: $number) {
            id
            number
            title
            url
          }
        }
      }
    `, {
      owner: config.owner,
      repo: config.repo,
      number: configuredNumber
    });

    const discussion = data?.repository?.discussion;
    if (discussion) return discussion;
  }

  const data = await githubGraphQL(config, `
    query MessageBoardDiscussions($owner: String!, $repo: String!) {
      repository(owner: $owner, name: $repo) {
        discussions(first: 30, orderBy: { field: UPDATED_AT, direction: DESC }) {
          nodes {
            id
            number
            title
            url
          }
        }
      }
    }
  `, {
    owner: config.owner,
    repo: config.repo
  });

  const discussions = data?.repository?.discussions?.nodes || [];

  const found = discussions.find((item) =>
    MESSAGE_BOARD_DISCUSSION_TITLE_RE.test(item.title || "") ||
    String(item.title || "").includes(MESSAGE_BOARD_DISCUSSION_TERM) ||
    String(item.url || "").includes("message-board")
  );

  if (!found) {
    const error = new Error("Message Board discussion was not found. Set MESSAGE_BOARD_DISCUSSION_NUMBER in the Worker environment for an exact match.");
    error.status = 404;
    throw error;
  }

  return found;
}

function flattenDiscussionComment(comment, parentId = "") {
  const base = {
    id: comment.id,
    parentId,
    author: comment.author?.login || "Unknown",
    bodyText: String(comment.bodyText || "").trim(),
    createdAt: comment.createdAt || "",
    updatedAt: comment.updatedAt || "",
    url: comment.url || ""
  };

  const replies = comment.replies?.nodes || [];
  return [
    base,
    ...replies.flatMap((reply) => flattenDiscussionComment(reply, comment.id))
  ];
}

async function listMessageBoardComments(config, env) {
  const discussion = await resolveMessageBoardDiscussion(config, env);

  const data = await githubGraphQL(config, `
    query MessageBoardComments($id: ID!) {
      node(id: $id) {
        ... on Discussion {
          id
          number
          title
          url
          comments(first: 50) {
            nodes {
              id
              bodyText
              createdAt
              updatedAt
              url
              author {
                login
              }
              replies(first: 25) {
                nodes {
                  id
                  bodyText
                  createdAt
                  updatedAt
                  url
                  author {
                    login
                  }
                  replies(first: 10) {
                    nodes {
                      id
                      bodyText
                      createdAt
                      updatedAt
                      url
                      author {
                        login
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  `, {
    id: discussion.id
  });

  const node = data?.node;
  const comments = (node?.comments?.nodes || [])
  .flatMap((comment) => flattenDiscussionComment(comment))
  .sort((a, b) => new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0));

  return {
    discussion: {
      id: node?.id || discussion.id,
      number: node?.number || discussion.number,
      title: node?.title || discussion.title,
      url: node?.url || discussion.url
    },
    comments
  };
}

async function deleteMessageBoardComment(config, payload) {
  const id = String(payload?.id || "").trim();

  if (!id) {
    const error = new Error("Comment id is required.");
    error.status = 400;
    throw error;
  }

  await githubGraphQL(config, `
    mutation DeleteMessageBoardComment($id: ID!) {
      deleteDiscussionComment(input: { id: $id }) {
        clientMutationId
      }
    }
  `, {
    id
  });

  return {
    deleted: id
  };
}

// Small-file Gmail fallback. Larger source materials use private R2 multipart storage.
const PPT_MAX_BYTES = 8 * 1024 * 1024;
const PPT_R2_MAX_BYTES = 200 * 1024 * 1024;
const PPT_CHUNK_BYTES = 5 * 1024 * 1024;
const PPT_SOURCE_LINK_MS = 72 * 60 * 60 * 1000;
const PPT_DOWNLOAD_LINK_MS = 10 * 60 * 1000;
const PPT_PROMPT_MAX_LENGTH = 6000;
const PPT_PREVIEW_MAX_BYTES = 1024 * 1024;
const PPT_BRIDGE_EVENT_NAMES = new Set(["dsh_discovered", "dsh_session_created", "dsh_g_sent"]);
const PPT_BRIDGE_EVENT_LIMIT = 100;

// Optional Dropbox App Folder bridge. Files contain an event and task ID only;
// no prompt, source URL, Gmail address, admin key, or agent credentials.
function pptDropboxConfigured(env) {
  return Boolean(env.PPT_DROPBOX_APP_KEY && env.PPT_DROPBOX_APP_SECRET && env.PPT_DROPBOX_REFRESH_TOKEN);
}
async function pptDropboxSignal(env, event, task) {
  if (!pptDropboxConfigured(env)) return false;
  if (!['created', 'completed'].includes(event) || !pptSafeId(task.id)) throw new Error('Invalid PPT Dropbox event');
  const oauth = await fetch('https://api.dropbox.com/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token', refresh_token: env.PPT_DROPBOX_REFRESH_TOKEN,
      client_id: env.PPT_DROPBOX_APP_KEY, client_secret: env.PPT_DROPBOX_APP_SECRET
    })
  });
  if (!oauth.ok) throw new Error('Dropbox token HTTP ' + oauth.status);
  const authorization = await oauth.json();
  if (typeof authorization.access_token !== 'string' || !authorization.access_token) throw new Error('Dropbox token missing');
  const target = event === 'created' ? 'queue' : 'done';
  const folder = await fetch('https://api.dropboxapi.com/2/files/create_folder_v2', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + authorization.access_token,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ path: '/' + target, autorename: false })
  });
  // Dropbox returns a conflict when the dedicated app folder already exists.
  if (!folder.ok && folder.status !== 409) throw new Error('Dropbox folder HTTP ' + folder.status);
  const filename = '/' + target + '/' + task.id + '.json';
  const payload = JSON.stringify({
    schema: 1, event: 'ppt.task.' + event, taskId: task.id,
    at: event === 'completed' ? task.completedAt : task.createdAt
  });
  const result = await fetch('https://content.dropboxapi.com/2/files/upload', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + authorization.access_token,
      'Content-Type': 'application/octet-stream',
      'Dropbox-API-Arg': JSON.stringify({ path: filename, mode: 'overwrite', autorename: false, mute: true })
    },
    body: payload
  });
  if (!result.ok) throw new Error('Dropbox upload HTTP ' + result.status);
  return true;
}

function pptTaskKey(id) { return "tasks/" + id + ".json"; }
// The original .pptx key remains readable for jobs submitted before file-type support.
function pptSourceKey(id) { return "sources/" + id + ".pptx"; }
function pptNewSourceKey(id) { return "sources/" + id + "/original"; }
function pptResultKey(id) { return "results/" + id + ".pptx"; }
function pptPreviewKey(id, page) { return "previews/" + id + "/" + page; }
function pptDerivedSlideKey(id, page) { return "previews/derived/" + id + "/" + page + ".webp"; }
function pptSafeId(id) { return /^PPT-\d{8}-[A-F0-9]{12}$/.test(id); }
function pptError(message, status = 400) { return jsonResponse({ success: false, error: message }, status); }
async function pptReadTask(bucket, id) {
  if (!pptSafeId(id)) return null;
  const object = await bucket.get(pptTaskKey(id));
  return object ? object.json() : null;
}
async function pptWriteTask(bucket, task) {
  await bucket.put(pptTaskKey(task.id), JSON.stringify(task), { httpMetadata: { contentType: "application/json" } });
}

function pptNormalizeBridgeEvent(raw) {
  if (!raw || typeof raw !== "object") throw Object.assign(new Error("无效的 bridge 事件"), { status: 400 });
  const event = String(raw.event || "").trim();
  if (!PPT_BRIDGE_EVENT_NAMES.has(event)) throw Object.assign(new Error("不支持的 bridge 事件：" + event), { status: 400 });
  const parsed = Date.parse(String(raw.ts || ""));
  if (!Number.isFinite(parsed)) throw Object.assign(new Error("bridge 事件时间无效"), { status: 400 });
  const item = { event, ts: new Date(parsed).toISOString() };
  if (raw.durationMs !== undefined && raw.durationMs !== null) {
    const durationMs = Number(raw.durationMs);
    if (!Number.isFinite(durationMs) || durationMs < 0 || durationMs > 24 * 60 * 60 * 1000) throw Object.assign(new Error("bridge durationMs 无效"), { status: 400 });
    item.durationMs = Math.round(durationMs);
  }
  if (typeof raw.ok === "boolean") item.ok = raw.ok;
  const reason = String(raw.reason || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 500);
  if (reason) item.reason = reason;
  const sessionUrl = String(raw.sessionUrl || "").trim().slice(0, 1000);
  if (sessionUrl) {
    if (sessionUrl === "unknown") item.sessionUrl = "unknown";
    else {
      let parsedUrl;
      try { parsedUrl = new URL(sessionUrl); } catch (_) { throw Object.assign(new Error("bridge sessionUrl 无效"), { status: 400 }); }
      if (parsedUrl.protocol !== "https:" || (parsedUrl.hostname !== "chatgpt.com" && !parsedUrl.hostname.endsWith(".chatgpt.com"))) throw Object.assign(new Error("bridge sessionUrl 仅允许 ChatGPT HTTPS 链接"), { status: 400 });
      item.sessionUrl = parsedUrl.href;
    }
  }
  return item;
}

function pptBridgeTiming(event) {
  const timing = { stage: event.event, at: event.ts };
  if (event.durationMs !== undefined) timing.durationMs = event.durationMs;
  if (event.sessionUrl) timing.sessionUrl = event.sessionUrl;
  if (event.ok !== undefined) timing.ok = event.ok;
  if (event.ok === false) timing.detail = event.reason ? "失败 · " + event.reason : "失败";
  else if (event.event === "dsh_g_sent" && event.ok === true) timing.detail = "发送成功";
  return timing;
}

async function handlePptBridgeEvents(request, env) {
  const bucket = env.PPT_FILES;
  if (!bucket) return pptError("任务存储不可用", 503);

  if (request.method === "GET") {
    const admin = request.headers.get("X-Admin-Key") || "";
    if (!env.ADMIN_UPLOAD_SECRET || admin !== env.ADMIN_UPLOAD_SECRET) return pptError("Unauthorized", 401);
    const id = new URL(request.url).searchParams.get("taskId") || "";
    const task = await pptReadTask(bucket, id);
    if (!task) return pptError("未找到任务", 404);
    return jsonResponse({
      success: true,
      taskId: task.id,
      events: Array.isArray(task.bridgeEvents) ? task.bridgeEvents : [],
      updatedAt: task.bridgeUpdatedAt || null
    });
  }

  if (!env.PPT_BRIDGE_EVENTS_SECRET) return pptError("Bridge 事件同步尚未配置", 503);
  const token = request.headers.get("X-Ppt-Bridge-Token") || "";
  if (!token || token !== env.PPT_BRIDGE_EVENTS_SECRET) return pptError("Unauthorized", 401);
  const payload = await request.json().catch(() => null);
  const taskId = String(payload?.taskId || "");
  if (!pptSafeId(taskId)) return pptError("任务 ID 不正确", 400);
  if (!Array.isArray(payload?.events) || payload.events.length < 1 || payload.events.length > 20) return pptError("events 应包含 1～20 条事件", 400);
  const task = await pptReadTask(bucket, taskId);
  if (!task) return pptError("未找到任务", 404);

  const incoming = payload.events.map(pptNormalizeBridgeEvent);
  const existing = Array.isArray(task.bridgeEvents) ? task.bridgeEvents.filter(item => item && typeof item === "object") : [];
  const keys = new Set(existing.map(item => String(item.event || "") + "|" + String(item.ts || "")));
  let accepted = 0;
  for (const event of incoming) {
    const key = event.event + "|" + event.ts;
    if (keys.has(key)) continue;
    keys.add(key);
    existing.push(event);
    accepted += 1;
  }
  existing.sort((a, b) => String(a.ts || "").localeCompare(String(b.ts || "")));
  task.bridgeEvents = existing.slice(-PPT_BRIDGE_EVENT_LIMIT);

  const timings = Array.isArray(task.timings) ? task.timings.filter(item => item && typeof item === "object") : [];
  const timingKeys = new Set(timings.map(item => String(item.stage || "") + "|" + String(item.at || "")));
  for (const event of task.bridgeEvents) {
    const key = event.event + "|" + event.ts;
    if (timingKeys.has(key)) continue;
    timings.push(pptBridgeTiming(event));
    timingKeys.add(key);
  }
  task.timings = timings.sort((a, b) => String(a.at || "").localeCompare(String(b.at || ""))).slice(-200);
  task.bridgeUpdatedAt = new Date().toISOString();
  const latestTs = incoming.reduce((max, item) => Math.max(max, Date.parse(item.ts) || 0), 0);
  if (latestTs && (!task.updatedAt || latestTs > Date.parse(task.updatedAt))) task.updatedAt = new Date(latestTs).toISOString();
  await pptWriteTask(bucket, task);
  return jsonResponse({ success: true, taskId, accepted, total: task.bridgeEvents.length, events: task.bridgeEvents });
}

function pptNewId() {
  return "PPT-" + new Date().toISOString().slice(0, 10).replace(/-/g, "") + "-" + crypto.randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase();
}

function pptValidPrompt(prompt) { return prompt.length >= 4 && prompt.length <= PPT_PROMPT_MAX_LENGTH; }

async function pptNotifyIntake(request, env, bucket, task) {
  const lines = [
    "TGG AI PPT 官网自动接单", "任务 ID：" + task.id,
    "任务类型：" + (task.sourceKey || task.size ? "上传素材" : "纯文字创作"),
    "文件名：" + (task.sourceKey || task.size ? task.name : "无（用户仅提供文字）"),
    "文件大小：" + task.size + " 字节",
    task.prompt ? "用户设计说明：" + task.prompt : "用户未填写设计说明：请完整阅读上传素材，自主选择适合内容的设计方向与统一视觉风格。若素材是 PPT，保留原有页数、内容顺序、关键数据和文字，在此基础上优化设计。"
  ];
  if (task.sourceKey || task.size) {
    const link = new URL(request.url);
    link.pathname = "/api/admin/ppt-source";
    link.search = new URLSearchParams({ id: task.id, token: task.sourceToken }).toString();
    lines.push("原始素材安全下载链接（72 小时有效）：" + link.href);
  } else {
    lines.push("本任务没有附件：请直接根据用户说明构思页面内容和数量。");
  }
  lines.push(
    "结果回传接口（POST）：" + new URL("/api/admin/ppt-agent", request.url).href,
    "结果回传凭证（仅限本任务，7 日有效）：" + task.agentToken,
    "逐页进度规则：开始制作前先用 X-Ppt-Agent-Action: start 回传 totalPages 和 completedPages:0；每制作完一页，立即用 progress 回传真实 completedPages，全部页面完成后才上传成品 PPTX。",
    "缩略图规则：不生成、不回传缩略图；只回传逐页真实完成进度和最终 PPTX。",
    "制作规则：先分析用户文字及可用素材。若为 PPT，请完整保留原稿每页内容和页数；若为文档、图片或纯文字，请理解信息并合理规划幻灯片。所有页面必须分别生成为完整的 16:9 图片，统一视觉风格，再将图片逐页整合为 PPTX。不要用 PPT 模板或 PPT Skill 直接排版生成设计。",
    "说明：邮件仅是任务通知；必须由接单代理执行设计并通过结果回传接口交付。"
  );
  try {
    await sendPptGmail(env, "[PPT-AI-TEST] " + task.id, lines.join("\n"));
    task.status = "email_sent";
    delete task.emailError;
    await pptWriteTask(bucket, task);
    try {
      const notifyTo = env.PPT_NOTIFY_EMAIL === undefined ? "1398469825@qq.com" : String(env.PPT_NOTIFY_EMAIL).trim();
      if (notifyTo) {
        const notice = [
          "TGG AI PPT · 新设计任务", "任务编号：" + task.id,
          "任务类型：" + (task.sourceKey || task.size ? "含素材文件" : "纯文字创作"),
          "文件名：" + task.name, "文件大小：" + task.size + " 字节",
          "当前状态：邮件已发送，等待 AI 接单",
          "请打开 ChatGPT，提醒 AI 检查 Gmail 中的新 PPT 设计任务。"
        ].join("\n");
        // Secondary notifications do not disclose the prompt, source URL or callback token.
        await sendPptGmail(env, "[TGG PPT 新任务] " + task.id, notice, undefined, undefined, notifyTo);
      }
      delete task.notifyError;
    } catch (notifyError) {
      task.notifyError = true;
      console.error("PPT owner notification failed", String(notifyError?.message || "unknown"));
    }
    await pptWriteTask(bucket, task);
    try {
      if (await pptDropboxSignal(env, 'created', task)) {
        task.dropboxNotifiedAt = new Date().toISOString();
        delete task.dropboxNotifyError;
      }
    } catch (dropboxError) {
      task.dropboxNotifyError = true;
      console.error('PPT Dropbox wake signal failed', String(dropboxError?.message || 'unknown'));
    }
    await pptWriteTask(bucket, task);
    return jsonResponse({ success: true, id: task.id, status: task.status, createdAt: task.createdAt });
  } catch (error) {
    task.emailError = true;
    await pptWriteTask(bucket, task);
    console.error("PPT R2 task mail failed", String(error?.message || "unknown"));
    return pptError("任务已保存，但邮件通知失败；请稍后重试", 502);
  }
}

async function handlePptStorage(request, env, action, ownerHash = null) {
  const bucket = env.PPT_FILES;
  if (!bucket) return pptError("大文件存储尚未启用，请联系管理员配置 R2", 503);
  if (ownerHash && action !== "init" && action !== "text") {
    const id = action === "part" ? request.headers.get("X-Ppt-Id") : (await request.clone().json()).id;
    const task = await pptReadTask(bucket, String(id || ""));
    if (!task || (task.ownerHash !== ownerHash &&
        (task.ownerHash || !env.ADMIN_UPLOAD_SECRET || request.headers.get("X-Admin-Key") !== env.ADMIN_UPLOAD_SECRET))) {
      return pptError("未找到任务", 404);
    }
  }
  if (action === "list") {
    const payload = await request.json().catch(() => ({}));
    const cursor = typeof payload.cursor === "string" && payload.cursor.length < 2048 ? payload.cursor : undefined;
    const listing = await bucket.list({ prefix: "tasks/", limit: 100, ...(cursor ? { cursor } : {}) });
    const keys = listing.objects.filter(object => /^tasks\/PPT-\d{8}-[A-F0-9]{12}\.json$/.test(object.key));
    const tasks = (await Promise.all(keys.map(async object => {
      const id = object.key.slice("tasks/".length, -".json".length);
      const task = await pptReadTask(bucket, id);
      if (!task || task.draft) return null;
      const result = await bucket.head(pptResultKey(id));
      return {
        id, name: task.name || "", size: task.size || 0,
        prompt: String(task.prompt || "").slice(0, PPT_PROMPT_MAX_LENGTH),
        status: result ? "completed" : task.status,
        storedStatus: task.status, hasResult: Boolean(result),
        createdAt: task.createdAt || null, updatedAt: task.updatedAt || null,
        completedAt: task.completedAt || null,
        totalPages: task.totalPages || 0, completedPages: task.completedPages || 0,
        emailError: Boolean(task.emailError), dropboxNotifyError: Boolean(task.dropboxNotifyError),
        dropboxNotifiedAt: task.dropboxNotifiedAt || null, previewPages: task.previewPages || [],
        timings: Array.isArray(task.timings) ? task.timings : [],
        bridgeEvents: Array.isArray(task.bridgeEvents) ? task.bridgeEvents : [],
        bridgeUpdatedAt: task.bridgeUpdatedAt || null
      };
    }))).filter(Boolean).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return jsonResponse({ success: true, tasks, cursor: listing.truncated ? listing.cursor : null, hasMore: Boolean(listing.truncated) });
  }
  if (action === "text") {
    const body = await request.json();
    const prompt = String(body.prompt || "").trim();
    if (!pptValidPrompt(prompt)) return pptError("设计说明应为 4～6000 字");
    const task = { ownerHash, id: pptNewId(), name: "文字创作任务", size: 0, prompt, createdAt: new Date().toISOString(), status: "uploaded", agentToken: crypto.randomUUID(), agentExpiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000 };
    await pptWriteTask(bucket, task);
    return pptNotifyIntake(request, env, bucket, task);
  }
  if (action === "init") {
    const body = await request.json();
    const filename = String(body.name || "").replace(/[\r\n"\\/]/g, "_").slice(0, 160);
    const size = Number(body.size);
    const prompt = String(body.prompt || "").trim();
    if (!filename || !Number.isSafeInteger(size) || size < 1 || size > PPT_R2_MAX_BYTES) return pptError("单个文件大小应在 1 字节至 200 MB 之间", 413);
    if (prompt.length > PPT_PROMPT_MAX_LENGTH) return pptError("设计说明不可超过 6000 字");
    const id = pptNewId();
    const sourceKey = pptNewSourceKey(id);
    const upload = await bucket.createMultipartUpload(sourceKey);
    const task = { ownerHash, id, name: filename, size, prompt, sourceKey, createdAt: new Date().toISOString(), status: "uploading", draft: Boolean(body.draft), draftExpiresAt: body.draft ? Date.now() + 24 * 60 * 60 * 1000 : undefined, uploadId: upload.uploadId, sourceToken: crypto.randomUUID(), sourceExpiresAt: Date.now() + PPT_SOURCE_LINK_MS, agentToken: crypto.randomUUID(), agentExpiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000 };
    await pptWriteTask(bucket, task);
    return jsonResponse({ success: true, id, uploadId: upload.uploadId, chunkSize: PPT_CHUNK_BYTES, createdAt: task.createdAt });
  }
  if (action === "part") {
    const id = request.headers.get("X-Ppt-Id") || "";
    const uploadId = request.headers.get("X-Ppt-Upload-Id") || "";
    const partNumber = Number(request.headers.get("X-Ppt-Part"));
    const task = await pptReadTask(bucket, id);
    if (!task || task.status !== "uploading" || task.uploadId !== uploadId) return pptError("上传任务不存在或已结束", 409);
    if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > Math.ceil(task.size / PPT_CHUNK_BYTES)) return pptError("无效的分片编号");
    const declaredSize = Number(request.headers.get("Content-Length") || 0);
    if (declaredSize > PPT_CHUNK_BYTES) return pptError("分片过大", 413);
    const chunk = await request.arrayBuffer();
    const expectedSize = Math.min(PPT_CHUNK_BYTES, task.size - (partNumber - 1) * PPT_CHUNK_BYTES);
    if (chunk.byteLength !== expectedSize) return pptError("分片大小无效", 413);
    const part = await bucket.resumeMultipartUpload(task.sourceKey || pptSourceKey(id), uploadId).uploadPart(partNumber, chunk);
    return jsonResponse({ success: true, partNumber: part.partNumber, etag: part.etag });
  }
  if (action === "preview") {
    const payload = await request.json().catch(() => ({}));
    const task = await pptReadTask(bucket, String(payload.id || ""));
    const page = Number(payload.page);
    if (!task) return pptError("未找到任务", 404);
    if (!Number.isInteger(page) || page < 1 || page > (task.totalPages || 0) || !Array.isArray(task.previewPages) || !task.previewPages.includes(page)) return pptError("此页暂无设计预览", 404);
    const object = await bucket.get(pptPreviewKey(task.id, page));
    if (!object) return pptError("设计预览暂不可用", 404);
    const contentType = task.previewTypes?.[page] || "image/webp";
    return new Response(object.body, { headers: { "Content-Type": contentType, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
  }
  const body = await request.json();
  const task = await pptReadTask(bucket, String(body.id || ""));
  if (!task) return pptError("未找到任务", 404);
  // Authenticated UI reads do not issue or invalidate the agent/download token.
  if (action === "source-file") {
    if (task.draft || task.status === "uploading" || !task.size) return pptError("没有可查看的原始素材", 404);
    const source = await bucket.get(task.sourceKey || pptSourceKey(task.id));
    if (!source) return pptError("原始素材不存在或已清理", 404);
    const headers = { "Content-Type": "application/octet-stream", "Content-Disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(task.name || "source"), "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
    if (Number.isSafeInteger(source.size)) headers["Content-Length"] = String(source.size);
    return new Response(source.body, { headers });
  }
  if (action === "slide-image") {
    if (task.draft) return pptError("未找到已提交任务", 404);
    return pptReadSlideImage(env, task, Number(body.page), body.full === true);
  }
  if (action === "discard") {
    if (!task.draft) return pptError("只能撤销未提交的临时素材", 409);
    if (task.uploadId) await bucket.resumeMultipartUpload(task.sourceKey || pptSourceKey(task.id), task.uploadId).abort().catch(() => {});
    await bucket.delete(task.sourceKey || pptSourceKey(task.id));
    await bucket.delete(pptTaskKey(task.id));
    return jsonResponse({ success: true });
  }
  if (action === "submit") {
    if (!task.draft && task.status === "uploaded" && task.emailError) return pptNotifyIntake(request, env, bucket, task);
    if (!task.draft && task.status === "email_sent") return jsonResponse({ success: true, id: task.id, status: task.status, createdAt: task.createdAt });
    if (!task.draft || task.status !== "ready") return pptError("请先完成素材上传", 409);
    if (Date.now() > task.draftExpiresAt) return pptError("临时素材已过期，请重新选择文件", 410);
    const prompt = String(body.prompt || "").trim();
    if (prompt.length > PPT_PROMPT_MAX_LENGTH) return pptError("设计说明不可超过 6000 字");
    task.prompt = prompt;
    task.draft = false;
    task.status = "uploaded";
    task.createdAt = new Date().toISOString();
    delete task.draftExpiresAt;
    await pptWriteTask(bucket, task);
    return pptNotifyIntake(request, env, bucket, task);
  }
  if (action === "status") {
    const result = await bucket.head(pptResultKey(task.id));
    return jsonResponse({ success: true, id: task.id, status: result ? "completed" : task.status, name: task.name, size: task.size, createdAt: task.createdAt, hasResult: Boolean(result), emailError: Boolean(task.emailError), cancelledAt: task.cancelledAt || null, completedPages: task.completedPages || 0, totalPages: task.totalPages || 0, previewPages: task.previewPages || [] });
  }
  if (action === "result") {
    const result = await bucket.get(pptResultKey(task.id));
    if (!result) return pptError("设计尚未完成，暂无可下载文件", 404);
    return new Response(result.body, { headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.presentationml.presentation", "Content-Disposition": "attachment; filename=\"TGG-AI-" + task.id + ".pptx\"", "Cache-Control": "private, no-store" } });
  }
  if (action === "result-link") {
    const result = await bucket.head(pptResultKey(task.id));
    if (!result) return pptError("设计尚未完成，暂无可下载文件", 404);
    task.downloadToken = crypto.randomUUID();
    task.downloadExpiresAt = Date.now() + PPT_DOWNLOAD_LINK_MS;
    await pptWriteTask(bucket, task);
    const url = new URL("/api/admin/ppt-download", request.url);
    url.search = new URLSearchParams({ id: task.id, token: task.downloadToken }).toString();
    return jsonResponse({ success: true, url: url.pathname + url.search, expiresIn: PPT_DOWNLOAD_LINK_MS / 1000 });
  }
  if (action !== "complete") return pptError("不支持的任务操作", 404);
  if (task.status === "email_sent") return jsonResponse({ success: true, id: task.id, status: task.status, createdAt: task.createdAt });
  if (task.status !== "uploading" || task.uploadId !== body.uploadId) return pptError("上传任务状态不匹配", 409);
  const parts = Array.isArray(body.parts) ? body.parts : [];
  const expected = Math.ceil(task.size / PPT_CHUNK_BYTES);
  if (parts.length !== expected || parts.some((p, i) => p.partNumber !== i + 1 || typeof p.etag !== "string" || !p.etag)) return pptError("上传分片不完整");
  await bucket.resumeMultipartUpload(task.sourceKey || pptSourceKey(task.id), task.uploadId).complete(parts);
  task.status = task.draft ? "ready" : "uploaded";
  delete task.uploadId;
  await pptWriteTask(bucket, task);
  return task.draft ? jsonResponse({ success: true, id: task.id, status: "ready", createdAt: task.createdAt }) : pptNotifyIntake(request, env, bucket, task);
}

async function handlePptSource(request, env) {
  if (!env.PPT_FILES) return pptError("文件存储尚未启用", 503);
  const url = new URL(request.url);
  const task = await pptReadTask(env.PPT_FILES, url.searchParams.get("id") || "");
  const provided = url.searchParams.get("token") || "";
  if (!task || !provided || provided !== task.sourceToken || Date.now() > task.sourceExpiresAt) return pptError("下载链接无效或已过期", 403);
  if (!task.sourceToken || !task.size) return pptError("此任务没有源文件", 404);
  const object = await env.PPT_FILES.get(task.sourceKey || pptSourceKey(task.id));
  if (!object) return pptError("源文件不存在", 404);
  return new Response(object.body, { headers: { "Content-Type": "application/octet-stream", "Content-Disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(task.name), "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
}

// A browser-native attachment response is more reliable on mobile than
// fetching a large Blob and clicking an in-memory object URL.
async function handlePptDownload(request, env) {
  if (!env.PPT_FILES) return pptError("文件存储尚未启用", 503);
  const url = new URL(request.url);
  const task = await pptReadTask(env.PPT_FILES, url.searchParams.get("id") || "");
  const token = url.searchParams.get("token") || "";
  if (!task || !token || token !== task.downloadToken || Date.now() > task.downloadExpiresAt) return pptError("下载链接无效或已过期，请返回任务页重新下载", 403);
  const result = await env.PPT_FILES.get(pptResultKey(task.id));
  if (!result) return pptError("设计成品暂不可用，请稍后重试", 404);
  const headers = {
    "Content-Type": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "Content-Disposition": "attachment; filename=\"TGG-AI-" + task.id + ".pptx\"",
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff"
  };
  if (Number.isSafeInteger(result.size)) headers["Content-Length"] = String(result.size);
  return new Response(result.body, {
    headers
  });
}

// The agent uploads only the PPTX. These low-resolution previews are derived by
// the website on demand and cached in R2; no extra agent callback is required.
function pptZipArchive(buffer) {
  if (buffer.byteLength < 22 || buffer.byteLength > 80 * 1048576) throw Error("成品体积暂不支持在线预览");
  const view = new DataView(buffer), bytes = new Uint8Array(buffer);
  let end = -1;
  for (let offset = buffer.byteLength - 22; offset >= Math.max(0, buffer.byteLength - 65557); offset--) {
    if (view.getUint32(offset, true) === 0x06054b50) { end = offset; break; }
  }
  if (end === -1) throw Error("不是有效的 PPTX 文件");
  const count = view.getUint16(end + 10, true);
  let position = view.getUint32(end + 16, true);
  if (count > 1500 || position >= buffer.byteLength) throw Error("PPTX 目录不受支持");
  const entries = new Map(), decoder = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (position + 46 > buffer.byteLength || view.getUint32(position, true) !== 0x02014b50) throw Error("PPTX 目录不完整");
    const method = view.getUint16(position + 10, true), packed = view.getUint32(position + 20, true);
    const size = view.getUint32(position + 24, true), nameLength = view.getUint16(position + 28, true);
    const extraLength = view.getUint16(position + 30, true), commentLength = view.getUint16(position + 32, true);
    const local = view.getUint32(position + 42, true);
    const next = position + 46 + nameLength + extraLength + commentLength;
    if (next > buffer.byteLength || local + 30 > buffer.byteLength || view.getUint32(local, true) !== 0x04034b50 || size > 40 * 1048576) throw Error("PPTX 文件条目异常");
    const name = decoder.decode(bytes.subarray(position + 46, position + 46 + nameLength));
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    if (start + packed > buffer.byteLength || entries.has(name)) throw Error("PPTX 文件内容不完整");
    entries.set(name, { method, packed, size, start });
    position = next;
  }
  return { buffer, entries };
}

async function pptZipBytes(zip, name) {
  const entry = zip.entries.get(name);
  if (!entry) throw Error("PPTX 缺少页面图片");
  const packed = zip.buffer.slice(entry.start, entry.start + entry.packed);
  let raw;
  if (entry.method === 0) raw = packed;
  else if (entry.method === 8) raw = await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer();
  else throw Error("PPTX 压缩方式不受支持");
  if (raw.byteLength !== entry.size) throw Error("PPTX 图片数据不完整");
  return new Uint8Array(raw);
}

function pptZipPath(source, target) {
  if (!target || /^(?:[a-z]+:|\/\/)/i.test(target)) throw Error("PPTX 包含不支持的外部资源");
  if (target.startsWith("/")) return target.slice(1);
  const parts = source.split("/"); parts.pop();
  for (const piece of target.split("/")) {
    if (piece === "..") parts.pop();
    else if (piece && piece !== ".") parts.push(piece);
  }
  return parts.join("/");
}

function pptXmlAttributes(xml) {
  const result = {};
  for (const match of xml.matchAll(/([\w:.-]+)\s*=\s*["']([^"']*)["']/g)) result[match[1]] = match[2].replace(/&amp;/g, "&");
  return result;
}

function pptXmlRelationships(xml) {
  const result = new Map();
  for (const match of xml.matchAll(/<(?:[\w.-]+:)?Relationship\s+([^>]+)>/g)) {
    const attr = pptXmlAttributes(match[1]);
    if (attr.Id && attr.Target && attr.TargetMode !== "External") result.set(attr.Id, attr.Target);
  }
  return result;
}

async function pptSlideImage(zip, page) {
  const decoder = new TextDecoder();
  let slides = [...zip.entries.keys()].filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => Number(a.match(/slide(\d+)\.xml$/)[1]) - Number(b.match(/slide(\d+)\.xml$/)[1]));
  if (zip.entries.has("ppt/presentation.xml") && zip.entries.has("ppt/_rels/presentation.xml.rels")) {
    const presentation = decoder.decode(await pptZipBytes(zip, "ppt/presentation.xml"));
    const rels = pptXmlRelationships(decoder.decode(await pptZipBytes(zip, "ppt/_rels/presentation.xml.rels")));
    const ordered = [];
    for (const match of presentation.matchAll(/<(?:[\w.-]+:)?sldId\s+([^>]+)>/g)) {
      const id = pptXmlAttributes(match[1])["r:id"];
      if (id && rels.has(id)) ordered.push(pptZipPath("ppt/presentation.xml", rels.get(id)));
    }
    if (ordered.length) slides = ordered;
  }
  if (page < 1 || page > slides.length || slides.length > 100) throw Error("预览页码无效");
  const slide = slides[page - 1], xml = decoder.decode(await pptZipBytes(zip, slide));
  const blip = xml.match(/<(?:[\w.-]+:)?blip\s+([^>]+)>/);
  const embed = blip && pptXmlAttributes(blip[1])["r:embed"];
  if (!embed) throw Error("该页不是整页图片格式");
  const relPath = "ppt/slides/_rels/" + slide.split("/").pop() + ".rels";
  const rels = pptXmlRelationships(decoder.decode(await pptZipBytes(zip, relPath)));
  if (!rels.has(embed)) throw Error("PPTX 图片关联信息不完整");
  const imagePath = pptZipPath(slide, rels.get(embed));
  const ext = imagePath.split(".").pop().toLowerCase();
  const mime = ext === "png" ? "image/png" : /^(jpg|jpeg)$/.test(ext) ? "image/jpeg" : ext === "webp" ? "image/webp" : null;
  if (!mime) throw Error("页面图片格式暂不支持在线预览");
  return { bytes: await pptZipBytes(zip, imagePath), mime };
}

async function pptTransformSlide(env, image) {
  if (image.bytes.byteLength > 20 * 1048576) throw Error("页面原图较大，无法生成轻量预览");
  const transformed = await env.IMAGES.input(new Blob([image.bytes], { type: image.mime }).stream())
    .transform({ width: 480 }).output({ format: "image/webp", quality: 75 });
  const response = await transformed.response();
  if (!response.ok) throw Error("页面图片压缩失败");
  return response.arrayBuffer();
}

async function pptWarmGallery(env, task) {
  if (!env.IMAGES || !env.PPT_FILES || !task.totalPages) return;
  const result = await env.PPT_FILES.get(pptResultKey(task.id));
  if (!result || result.size > 80 * 1048576) return;
  const zip = pptZipArchive(await result.arrayBuffer());
  for (let page = 1; page <= Math.min(task.totalPages, 20); page++) {
    const key = pptDerivedSlideKey(task.id, page);
    if (await env.PPT_FILES.head(key)) continue;
    try {
      const preview = await pptTransformSlide(env, await pptSlideImage(zip, page));
      await env.PPT_FILES.put(key, preview, { httpMetadata: { contentType: "image/webp" } });
    } catch (error) { console.warn("PPT gallery page failed", task.id, page, String(error?.message || error)); }
  }
}

async function handlePptSlide(request, env) {
  if (!env.PPT_FILES) return pptError("文件存储尚未启用", 503);
  const url = new URL(request.url), id = url.searchParams.get("id") || "";
  const token = url.searchParams.get("token") || "", page = Number(url.searchParams.get("page"));
  const full = url.searchParams.get("full") === "1";
  const task = await pptReadTask(env.PPT_FILES, id);
  if (!task || !token || token !== task.downloadToken || Date.now() > task.downloadExpiresAt) return pptError("预览链接已过期，请重新打开任务详情", 403);
  return pptReadSlideImage(env, task, page, full);
}

async function pptReadSlideImage(env, task, page, full) {
  const id = task.id;
  if (!Number.isInteger(page) || page < 1 || page > 100 || (task.totalPages && page > task.totalPages)) return pptError("预览页码无效", 400);
  if (!full) {
    const cached = await env.PPT_FILES.get(pptDerivedSlideKey(id, page));
    if (cached) return new Response(cached.body, { headers: { "Content-Type": "image/webp", "Cache-Control": "private, max-age=600", "X-Content-Type-Options": "nosniff" } });
    if (!env.IMAGES) return pptError("轻量预览尚未启用", 503);
  }
  const result = await env.PPT_FILES.get(pptResultKey(id));
  if (!result) return pptError("设计成品暂不可用", 404);
  if (result.size > 80 * 1048576) return pptError("成品较大，请下载 PPT 查看", 413);
  try {
    const image = await pptSlideImage(pptZipArchive(await result.arrayBuffer()), page);
    if (full) return new Response(image.bytes, { headers: { "Content-Type": image.mime, "Cache-Control": "private, max-age=600", "X-Content-Type-Options": "nosniff" } });
    const preview = await pptTransformSlide(env, image);
    await env.PPT_FILES.put(pptDerivedSlideKey(id, page), preview, { httpMetadata: { contentType: "image/webp" } });
    return new Response(preview, { headers: { "Content-Type": "image/webp", "Cache-Control": "private, max-age=600", "X-Content-Type-Options": "nosniff" } });
  } catch (error) { return pptError("预览生成失败：" + String(error?.message || error), 422); }
}

// A task-scoped callback for an external design agent. This token is unrelated
// to the user's admin password and cannot list, read, or alter other jobs.
async function handlePptAgent(request, env, ctx) {
  const bucket = env.PPT_FILES;
  if (!bucket) return pptError("任务存储不可用", 503);
  const id = request.headers.get("X-Ppt-Id") || "";
  const token = request.headers.get("X-Ppt-Agent-Token") || "";
  const action = request.headers.get("X-Ppt-Agent-Action") || "";
  const task = await pptReadTask(bucket, id);
  if (!task || !token || token !== task.agentToken || Date.now() > task.agentExpiresAt) return pptError("回传凭证无效或已过期", 403);
  if (task.status === "uploading" || task.status === "completed" || task.status === "cancelled") return pptError("任务当前不可修改", 409);
  if (action === "preview") {
    const page = Number(request.headers.get("X-Ppt-Page"));
    if (!task.totalPages || !["designing", "exporting"].includes(task.status)) return pptError("请先开始逐页设计", 409);
    if (!Number.isInteger(page) || page < 1 || page > task.totalPages || page > (task.completedPages || 0) + 1) return pptError("预览页码无效", 400);
    const contentType = (request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
    if (!["image/png", "image/jpeg", "image/webp"].includes(contentType)) return pptError("仅支持 PNG、JPEG 或 WebP 预览", 415);
    const declaredLength = Number(request.headers.get("Content-Length") || 0);
    if (declaredLength > PPT_PREVIEW_MAX_BYTES) return pptError("缩略图超过 1 MB", 413);
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (!bytes.length || bytes.byteLength > PPT_PREVIEW_MAX_BYTES) return pptError("缩略图大小无效", 413);
    const signature = contentType === "image/png" ? bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)
      : contentType === "image/jpeg" ? bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9
      : bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP";
    if (!signature) return pptError("缩略图内容与声明格式不匹配", 415);
    await bucket.put(pptPreviewKey(id, page), bytes, { httpMetadata: { contentType } });
    task.previewPages = [...new Set([...(task.previewPages || []), page])].sort((a, b) => a - b);
    task.previewTypes = { ...(task.previewTypes || {}), [page]: contentType };
    await pptWriteTask(bucket, task);
    return jsonResponse({ success: true, id, page, previewPages: task.previewPages });
  }
  if (action === "start" || action === "progress") {
    const payload = await request.json().catch(() => ({}));
    const total = Number(payload.totalPages);
    const done = Number(payload.completedPages || 0);
    if (!Number.isInteger(total) || total < 1 || total > 500 || !Number.isInteger(done) || done < 0 || done > total) return pptError("页面进度无效");
    if (task.totalPages && total !== task.totalPages) return pptError("总页数不可改变", 409);
    if (done < (task.completedPages || 0)) return pptError("进度不可倒退", 409);
    task.totalPages = total;
    task.completedPages = done;
    task.status = done === total ? "exporting" : "designing";
    task.updatedAt = new Date().toISOString();
    await pptWriteTask(bucket, task);
    return jsonResponse({ success: true, id, status: task.status, completedPages: done, totalPages: total });
  }
  if (action === "result-init") {
    if (task.status !== "exporting") return pptError("请先完成全部页面设计", 409);
    const payload = await request.json().catch(() => ({}));
    const size = Number(payload.size);
    if (!Number.isSafeInteger(size) || size < 4 || size > PPT_R2_MAX_BYTES) return pptError("成品 PPTX 大小无效", 413);
    if (task.resultUploadId) return pptError("已有未结束的成品上传", 409);
    const upload = await bucket.createMultipartUpload(pptResultKey(id));
    task.resultUploadId = upload.uploadId;
    task.resultSize = size;
    await pptWriteTask(bucket, task);
    return jsonResponse({ success: true, uploadId: upload.uploadId, chunkSize: PPT_CHUNK_BYTES });
  }
  if (action === "result-part") {
    const uploadId = request.headers.get("X-Ppt-Upload-Id") || "";
    const index = Number(request.headers.get("X-Ppt-Part"));
    if (!uploadId || task.resultUploadId !== uploadId || !Number.isInteger(index) || index < 1 || index > Math.ceil(task.resultSize / PPT_CHUNK_BYTES)) return pptError("成品分片参数无效", 409);
    const bytes = await request.arrayBuffer();
    const expected = Math.min(PPT_CHUNK_BYTES, task.resultSize - (index - 1) * PPT_CHUNK_BYTES);
    if (bytes.byteLength !== expected || (index === 1 && (new Uint8Array(bytes)[0] !== 0x50 || new Uint8Array(bytes)[1] !== 0x4b))) return pptError("成品分片大小或 PPTX 文件头无效", 400);
    const part = await bucket.resumeMultipartUpload(pptResultKey(id), uploadId).uploadPart(index, bytes);
    return jsonResponse({ success: true, partNumber: part.partNumber, etag: part.etag });
  }
  if (action === "result-complete") {
    const payload = await request.json().catch(() => ({}));
    if (!task.resultUploadId || payload.uploadId !== task.resultUploadId) return pptError("未找到对应的成品上传", 409);
    const parts = Array.isArray(payload.parts) ? payload.parts : [];
    const count = Math.ceil(task.resultSize / PPT_CHUNK_BYTES);
    if (parts.length !== count || parts.some((part, i) => part.partNumber !== i + 1 || typeof part.etag !== "string" || !part.etag)) return pptError("成品分片不完整");
    await bucket.resumeMultipartUpload(pptResultKey(id), task.resultUploadId).complete(parts);
    task.status = "completed";
    task.completedAt = new Date().toISOString();
    delete task.resultUploadId;
    delete task.agentToken;
    await pptWriteTask(bucket, task);
    try {
      await pptDropboxSignal(env, 'completed', task);
    } catch (dropboxError) {
      console.error('PPT Dropbox completion signal failed', String(dropboxError?.message || 'unknown'));
    }
    if (ctx?.waitUntil && env.IMAGES) ctx.waitUntil(pptWarmGallery(env, task).catch(error => console.warn('PPT gallery warmup failed', String(error?.message || error))));
    return jsonResponse({ success: true, id, status: "completed" });
  }
  return pptError("不支持的代理操作", 404);
}

async function handlePptIntake(request, env) {
  if (!(env.GMAIL_CLIENT_ID && env.GMAIL_CLIENT_SECRET && env.GMAIL_REFRESH_TOKEN)) {
    return jsonResponse({ success: false, error: "PPT 自动邮件尚未完成 Gmail 授权配置" }, 503);
  }
  const type = request.headers.get("Content-Type") || "";
  if (!type.startsWith("multipart/form-data")) return jsonResponse({ success: false, error: "请上传素材文件" }, 400);
  if (Number(request.headers.get("Content-Length") || 0) > PPT_MAX_BYTES + 65536) {
    return jsonResponse({ success: false, error: "当前单个文件最大为 8 MB" }, 413);
  }
  const form = await request.formData();
  const file = form.get("file");
  const prompt = String(form.get("prompt") || "").trim();
  if (!(file instanceof File)) return jsonResponse({ success: false, error: "请选择素材文件" }, 400);
  if (!file.size || file.size > PPT_MAX_BYTES) return jsonResponse({ success: false, error: "当前单个文件最大为 8 MB" }, 413);
  if (prompt.length > PPT_PROMPT_MAX_LENGTH) return jsonResponse({ success: false, error: "设计说明不可超过 6000 字" }, 400);
  const bytes = new Uint8Array(await file.arrayBuffer());

  const id = pptNewId();
  const name = file.name.replace(/[\r\n"\\/]/g, "_").slice(0, 160);
  const body = [
    "TGG AI PPT 官网自动接单", "任务 ID：" + id, "文件名：" + name,
    prompt ? "用户设计说明：" + prompt : "用户未填写设计说明：请分析附件素材，自主选择适合的视觉风格和优化方案；若为 PPT，保留原稿页数、内容顺序、关键文字与数据。",
    "制作规则：分析素材和用户说明。PPT 保持原稿内容与页数；其他文件合理规划页面。每页独立生图，16:9，统一视觉，最终合成 PPTX，不用 PPT Skill 直接排版。",
    "邮件由官网后台自动发送，原始素材已作为附件包含。"
  ].join("\n");

  try {
    await sendPptGmail(env, "[PPT-AI-TEST] " + id, body, name, bytes);
    return jsonResponse({ success: true, id, status: "email_sent", createdAt: new Date().toISOString() });
  } catch (error) {
    // Keep credential/API error details out of the public response.
    console.error("PPT Gmail API send failed", String(error?.message || "unknown"));
    return jsonResponse({ success: false, error: "服务器邮件发送失败，请管理员检查 Gmail 授权" }, 502);
  }
}

async function sendPptGmail(env, subject, body, filename, attachment, recipient) {
  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env.GMAIL_CLIENT_ID, client_secret: env.GMAIL_CLIENT_SECRET, refresh_token: env.GMAIL_REFRESH_TOKEN, grant_type: "refresh_token" })
  });
  if (!tokenResponse.ok) throw new Error("Gmail token exchange HTTP " + tokenResponse.status);
  const token = (await tokenResponse.json()).access_token;
  if (!token) throw new Error("Gmail token missing");
  const to = recipient || env.PPT_INBOX_EMAIL || "tgg508034@gmail.com";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw new Error("Invalid recipient");
  const boundary = "ppt-" + crypto.randomUUID();
  const utf8 = new TextEncoder();
  const mime = [
    "To: " + to, "Subject: =?UTF-8?B?" + pptBase64(utf8.encode(subject)) + "?=",
    "MIME-Version: 1.0", "Content-Type: multipart/mixed; boundary=\"" + boundary + "\"", "",
    "--" + boundary, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", pptBase64(utf8.encode(body)), "",
    ...(attachment ? ["--" + boundary, "Content-Type: application/octet-stream", "Content-Disposition: attachment; filename*=UTF-8''" + encodeURIComponent(filename), "Content-Transfer-Encoding: base64", "", pptBase64(attachment), ""] : []),
    "--" + boundary + "--", ""
  ].join("\r\n");
  const raw = pptBase64(utf8.encode(mime)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const response = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ raw })
  });
  if (!response.ok) throw new Error("Gmail send HTTP " + response.status);
}

function pptBase64(data) {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const parts = [];
  let block = "";
  for (let i = 0; i < data.length; i += 3) {
    const a = data[i], b = data[i + 1] || 0, c = data[i + 2] || 0;
    const n = (a << 16) | (b << 8) | c;
    block += chars[(n >>> 18) & 63] + chars[(n >>> 12) & 63] + (i + 1 < data.length ? chars[(n >>> 6) & 63] : "=") + (i + 2 < data.length ? chars[n & 63] : "=");
    if (block.length >= 16384) { parts.push(block); block = ""; }
  }
  if (block) parts.push(block);
  return parts.join("");
}


