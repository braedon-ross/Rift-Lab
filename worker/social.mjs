const profileCodePattern = /^[a-f0-9]{32}$/;
const skinChampionPattern = /^[A-Za-z0-9_]{1,40}$/;
const profileArtPattern = /^([A-Za-z0-9_]{1,40})(?::([1-9][0-9]{0,3}))?$/;
const skinVersionPattern = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;
const profileFlairs = new Set(["", "ward-enjoyer", "last-game", "poro-parent", "objective-gremlin", "river-taxi"]);
const socialSkinCache = new Map();

async function readSocialBody(request) {
  if (!request.headers.get("content-type")?.startsWith("application/json") || !request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > 2048) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
  try { return JSON.parse(text + decoder.decode()); } catch { return null; }
}

async function officialSkins(champion, version) {
  const key = version + "/" + champion;
  if (!socialSkinCache.has(key)) {
    const pending = fetch("https://ddragon.leagueoflegends.com/cdn/" + version + "/data/en_US/champion/" + champion + ".json",
      { signal: AbortSignal.timeout(7000) }).then(async (response) => {
      if (!response.ok) return null;
      return (await response.json()).data?.[champion]?.skins ?? null;
    }).then((skins) => {
      if (!skins) socialSkinCache.delete(key);
      return skins;
    }).catch((error) => {
      socialSkinCache.delete(key);
      throw error;
    });
    if (socialSkinCache.size >= 160) socialSkinCache.delete(socialSkinCache.keys().next().value);
    socialSkinCache.set(key, pending);
  }
  return socialSkinCache.get(key);
}

async function validProfileArt(value, version) {
  const match = typeof value === "string" && value.match(profileArtPattern);
  if (!match) return false;
  const [, champion, number] = match;
  if (!number) return true;
  if (!skinVersionPattern.test(version ?? "")) return false;
  return Boolean((await officialSkins(champion, version))?.some((skin) =>
    skin.num === Number(number) && !Object.hasOwn(skin, "parentSkin")));
}

async function handleSocial(request, url, db, userId) {
  if (!userId) return json({ error: "Sign in to Rift Lab." }, 401);
  if (!db) return json({ error: "Profiles and wishlists are unavailable on this host." }, 503);
  const statement = (sql, ...values) => db.prepare(sql).bind(...values);
  const relativeTo = (a, b) => a < b ? [a, b] : [b, a];
  const publicFields = "code, name, riot_id, avatar, banner, bio, mains, discoverable, flair";
  const findProfile = (code) => statement("SELECT user_id, " + publicFields + " FROM social_profiles WHERE code = ?", code).first();
  const own = () => statement("SELECT " + publicFields + " FROM social_profiles WHERE user_id = ?", userId).first();
  const viewProfile = (profile, showRiotId) => ({
    code: profile.code, name: profile.name, riotId: showRiotId ? profile.riot_id : "",
    avatar: profile.avatar, banner: profile.banner,
    bio: profile.bio, mains: JSON.parse(profile.mains), discoverable: profile.discoverable === 1,
    flair: profile.flair,
  });
  const wishes = async (id) => {
    const { results } = await statement(
      `SELECT champion, skin_num AS number, skin_name AS name, is_chroma FROM social_wishes
       WHERE user_id = ? AND (is_chroma IS NULL OR is_chroma = 0) ORDER BY skin_name LIMIT 200`, id,
    ).all();
    const legacy = [...new Set(results.filter((skin) => skin.is_chroma === null).map((skin) => skin.champion))].slice(0, 12);
    const checks = await Promise.allSettled(legacy.map((champion) => officialSkins(champion, "16.23.1")));
    const verified = new Map(legacy.map((champion, index) => [champion, checks[index].value]));
    const updates = [];
    for (const skin of results) {
      if (skin.is_chroma !== null) continue;
      const match = verified.get(skin.champion)?.find((entry) => entry.num === skin.number);
      if (!match) continue;
      skin.is_chroma = Object.hasOwn(match, "parentSkin") ? 1 : 0;
      updates.push(statement(
        "UPDATE social_wishes SET is_chroma = ? WHERE user_id = ? AND champion = ? AND skin_num = ? AND is_chroma IS NULL",
        skin.is_chroma, id, skin.champion, skin.number,
      ));
    }
    if (updates.length) await db.batch(updates);
    return results.filter((skin) => skin.is_chroma === 0).map(({ champion, number, name }) => ({ champion, number, name }));
  };
  const relation = (row) => !row ? "none" : row.accepted ? "friend" : row.requester === userId ? "outgoing" : "incoming";

  const chatPair = async (code) => {
    if (!profileCodePattern.test(code ?? "")) return null;
    const target = await findProfile(code);
    return target && target.user_id !== userId ? relativeTo(userId, target.user_id) : null;
  };
  const friendship = "EXISTS (SELECT 1 FROM social_friends WHERE user_a = ? AND user_b = ? AND accepted = 1)";
  const chatUnavailable = () => json({ error: "Chat is available between accepted friends." }, 403);

  if (request.method === "GET") {
    if (url.searchParams.has("chat")) {
      const pair = await chatPair(url.searchParams.get("chat"));
      if (!pair || !await statement("SELECT 1 AS allowed WHERE " + friendship, ...pair).first()) return chatUnavailable();
      const { results } = await statement(
        `SELECT id, sender, message, sent_at FROM social_messages
         WHERE user_a = ? AND user_b = ? AND ${friendship} ORDER BY id DESC LIMIT 60`, ...pair, ...pair,
      ).all();
      return json({ messages: results.reverse().map(({ id, sender, message, sent_at }) =>
        ({ id, mine: sender === userId, text: message, sentAt: sent_at })) });
    }
    if (url.searchParams.has("search")) {
      const query = url.searchParams.get("search").trim();
      if (query.length > 32) return json({ error: "Use up to 32 characters to search profiles." }, 400);
      const { results } = await statement(
        `SELECT code, name, avatar, mains FROM social_profiles
         WHERE discoverable = 1 AND user_id != ? AND instr(lower(name), lower(?)) > 0
         ORDER BY name COLLATE NOCASE, code LIMIT 30`, userId, query,
      ).all();
      return json({ profiles: results.map(({ code, name, avatar, mains }) => ({ code, name, avatar, mains: JSON.parse(mains) })) });
    }
    const code = url.searchParams.get("profile");
    if (code) {
      if (!profileCodePattern.test(code)) return json({ error: "Enter a valid profile code." }, 400);
      const target = await findProfile(code);
      if (!target) return json({ error: "Profile not found." }, 404);
      const self = target.user_id === userId;
      const row = self ? null : await statement(
        "SELECT requester, accepted FROM social_friends WHERE user_a = ? AND user_b = ?",
        ...relativeTo(userId, target.user_id),
      ).first();
      const relationship = self ? "self" : relation(row);
      const visible = self || relationship === "friend";
      return json({ profile: viewProfile(target, visible),
        relationship, wishlist: visible ? await wishes(target.user_id) : null });
    }
    const profile = await own();
    if (!profile) return json({ profile: null, wishlist: [], friends: [] });
    const [list, links] = await Promise.all([wishes(userId), statement(
      `SELECT p.code, p.name, f.requester, f.accepted FROM social_friends f
       JOIN social_profiles p ON p.user_id = CASE WHEN f.user_a = ? THEN f.user_b ELSE f.user_a END
       WHERE f.user_a = ? OR f.user_b = ? ORDER BY f.accepted DESC, p.name LIMIT 100`,
      userId, userId, userId,
    ).all()]);
    return json({ profile: viewProfile(profile, true), wishlist: list,
      friends: links.results.map((entry) => ({ code: entry.code, name: entry.name, relationship: relation(entry) })) });
  }

  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  if (request.headers.get("origin") !== url.origin) return json({ error: "Invalid request origin." }, 403);
  const body = await readSocialBody(request);
  if (!body || typeof body !== "object") return json({ error: "Invalid request." }, 400);
  if (body.action === "chat-send") {
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!message || message.length > 300 || typeof body.nonce !== "string" || !profileCodePattern.test(body.nonce)) {
      return json({ error: "Enter a message of up to 300 characters." }, 400);
    }
    const pair = await chatPair(body.code);
    if (!pair) return chatUnavailable();
    const result = await statement(
      `INSERT INTO social_messages (user_a, user_b, sender, nonce, message, sent_at)
       SELECT ?, ?, ?, ?, ?, ? WHERE ${friendship} ON CONFLICT(sender, nonce) DO NOTHING`,
      ...pair, userId, body.nonce, message, Date.now(), ...pair,
    ).run();
    if (!result.meta.changes && !await statement(
      `SELECT 1 FROM social_messages WHERE user_a = ? AND user_b = ? AND sender = ? AND nonce = ? AND message = ?
       AND ${friendship}`, ...pair, userId, body.nonce, message, ...pair,
    ).first()) return chatUnavailable();
    return json({ ok: true });
  }
  if (body.action === "profile") {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const riot = typeof body.riotId === "string" ? body.riotId.trim() : "";
    const bio = typeof body.bio === "string" ? body.bio.trim() : null;
    const mains = body.mains ?? null;
    const discoverable = typeof body.discoverable === "boolean" ? Number(body.discoverable) : null;
    const flair = body.flair ?? null;
    if (!name || name.length > 32 || riot.length > 64 || (riot && !/^[^#]+#[^#]+$/.test(riot))) {
      return json({ error: "Enter a display name and, optionally, a Riot ID in GameName#TAG format." }, 400);
    }
    if ((bio?.length ?? 0) > 180 || (mains !== null && (!Array.isArray(mains) || mains.length > 3 ||
        mains.some((id) => typeof id !== "string" || !/^[a-z0-9-]{1,40}$/.test(id)) || new Set(mains).size !== mains.length))) {
      return json({ error: "Use up to 180 characters for your bio and choose up to three different champions." }, 400);
    }
    if (flair !== null && !profileFlairs.has(flair)) {
      return json({ error: "Choose an available profile title." }, 400);
    }
    const { avatar = "Ashe", banner = "Ashe" } = body;
    const artwork = await Promise.all([validProfileArt(avatar, body.avatarVersion), validProfileArt(banner, body.bannerVersion)]);
    if (artwork.includes(false)) {
      return json({ error: "Choose available champion or skin artwork." }, 400);
    }
    const mainsJson = mains === null ? null : JSON.stringify(mains);
    await statement(
      `INSERT INTO social_profiles (user_id, code, name, riot_id, avatar, banner, bio, mains, discoverable, flair)
       VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, ''), COALESCE(?, '[]'), COALESCE(?, 0), COALESCE(?, ''))
       ON CONFLICT(user_id) DO UPDATE SET name = excluded.name, riot_id = excluded.riot_id,
       avatar = excluded.avatar, banner = excluded.banner,
       bio = COALESCE(?, social_profiles.bio), mains = COALESCE(?, social_profiles.mains),
       discoverable = COALESCE(?, social_profiles.discoverable),
       flair = COALESCE(?, social_profiles.flair)`,
      userId, crypto.randomUUID().replaceAll("-", ""), name, riot, avatar, banner,
      bio, mainsJson, discoverable, flair, bio, mainsJson, discoverable, flair,
    ).run();
    return json({ ok: true });
  }

  if (!await own()) return json({ error: "Set up your Rift Lab profile to use friends and wishlists." }, 409);
  if (body.action === "wish-add" || body.action === "wish-remove") {
    const { champion, number, version } = body;
    if (!skinChampionPattern.test(champion ?? "") || !Number.isSafeInteger(number) || number < 1 || number > 9999) {
      return json({ error: "Choose a valid skin from the champion catalogue." }, 400);
    }
    if (body.action === "wish-remove") {
      await statement("DELETE FROM social_wishes WHERE user_id = ? AND champion = ? AND skin_num = ?", userId, champion, number).run();
      return json({ ok: true });
    }
    if (!skinVersionPattern.test(version ?? "")) return json({ error: "Invalid champion data version." }, 400);
    const skin = (await officialSkins(champion, version))?.find((entry) =>
      entry.num === number && !Object.hasOwn(entry, "parentSkin"));
    if (!skin) return json({ error: "Choose a base skin from the champion catalogue." }, 404);
    const result = await statement(
      `INSERT INTO social_wishes (user_id, champion, skin_num, skin_name, is_chroma)
       SELECT ?, ?, ?, ?, 0 WHERE (SELECT COUNT(*) FROM social_wishes WHERE user_id = ? AND is_chroma IS NOT 1) < 200
       ON CONFLICT(user_id, champion, skin_num) DO UPDATE SET skin_name = excluded.skin_name, is_chroma = 0`,
      userId, champion, number, skin.name, userId,
    ).run();
    if (!result.meta.changes && !await statement(
      "SELECT 1 FROM social_wishes WHERE user_id = ? AND champion = ? AND skin_num = ?", userId, champion, number,
    ).first()) return json({ error: "Your wishlist is full." }, 409);
    return json({ ok: true, skin: { champion, number, name: skin.name } });
  }

  if (!["friend-request", "friend-accept", "friend-remove"].includes(body.action) || !profileCodePattern.test(body.code ?? "")) {
    return json({ error: "Choose a valid profile and friend action." }, 400);
  }
  const target = await findProfile(body.code);
  if (!target || target.user_id === userId) return json({ error: "Choose another Rift Lab profile." }, 404);
  const [a, b] = relativeTo(userId, target.user_id);
  if (body.action === "friend-request") {
    await statement(
      `INSERT INTO social_friends (user_a, user_b, requester)
       SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM social_friends WHERE user_a = ? OR user_b = ?) < 100
         AND (SELECT COUNT(*) FROM social_friends WHERE user_a = ? OR user_b = ?) < 100
       ON CONFLICT DO NOTHING`, a, b, userId, userId, userId, target.user_id, target.user_id,
    ).run();
  } else if (body.action === "friend-accept") {
    await statement("UPDATE social_friends SET accepted = 1 WHERE user_a = ? AND user_b = ? AND requester = ?",
      a, b, target.user_id).run();
  } else {
    await statement("DELETE FROM social_friends WHERE user_a = ? AND user_b = ?", a, b).run();
  }
  const next = await statement("SELECT requester, accepted FROM social_friends WHERE user_a = ? AND user_b = ?", a, b).first();
  if (body.action === "friend-request" && !next) return json({ error: "One of the friends lists is full." }, 409);
  return json({ ok: true, relationship: relation(next) });
}


const clipMaxBytes = 20 * 1024 * 1024;
const clipLimit = 5;

async function readClipBytes(request, size) {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const bytes = new Uint8Array(size);
  let offset = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) return offset === size ? bytes : null;
    if (offset + value.length > size) {
      await reader.cancel();
      return null;
    }
    bytes.set(value, offset);
    offset += value.length;
  }
}

function clipRange(value, size) {
  const range = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!range || (!range[1] && !range[2])) return null;
  const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || start > end) return null;
  return { offset: start, length: end - start + 1 };
}

async function handleClips(request, url, env, userId) {
  if (!userId) return json({ error: "Sign in to view clips." }, 401);
  const { DB: db, BUCKET: bucket } = env;
  if (!db || !bucket) return json({ error: "Clip storage is unavailable on this host." }, 503);
  const query = (sql, ...values) => db.prepare(sql).bind(...values);
  const id = url.searchParams.get("id");
  const code = url.searchParams.get("profile");
  if (request.method === "GET" && code && !id) {
    if (!profileCodePattern.test(code)) return json({ error: "Profile not found." }, 404);
    const { results } = await query(
      `SELECT c.id, c.title FROM social_clips c JOIN social_profiles p ON p.user_id = c.user_id
       WHERE p.code = ? ORDER BY c.created_at DESC, c.id DESC LIMIT ?`, code, clipLimit,
    ).all();
    return json({ clips: results });
  }
  if ((request.method === "GET" || request.method === "HEAD") && profileCodePattern.test(id ?? "")) {
    const clip = await query("SELECT mime, size FROM social_clips WHERE id = ?", id).first();
    if (!clip) return json({ error: "Clip not found." }, 404);
    const headers = new Headers({ "Content-Type": clip.mime, "Accept-Ranges": "bytes",
      "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
    const rangeHeader = request.headers.get("Range");
    const range = rangeHeader ? clipRange(rangeHeader, clip.size) : undefined;
    if (rangeHeader && !range) {
      headers.set("Content-Range", "bytes */" + clip.size);
      return new Response(null, { status: 416, headers });
    }
    if (range) headers.set("Content-Range", "bytes " + range.offset + "-" +
      (range.offset + range.length - 1) + "/" + clip.size);
    headers.set("Content-Length", String(range?.length ?? clip.size));
    if (request.method === "HEAD") return new Response(null, { status: range ? 206 : 200, headers });
    const object = await bucket.get("profile-clips/" + id, range ? { range } : undefined);
    if (!object) return json({ error: "Clip not found." }, 404);
    return new Response(object.body, { status: range ? 206 : 200, headers });
  }
  if (request.method !== "POST" && request.method !== "DELETE") return json({ error: "Invalid clip request." }, 400);
  if (request.headers.get("origin") !== url.origin) return json({ error: "Invalid request origin." }, 403);
  if (request.method === "DELETE") {
    if (!profileCodePattern.test(id ?? "") ||
        !await query("SELECT 1 FROM social_clips WHERE id = ? AND user_id = ?", id, userId).first()) {
      return json({ error: "Clip not found." }, 404);
    }
    await bucket.delete("profile-clips/" + id);
    await query("DELETE FROM social_clips WHERE id = ? AND user_id = ?", id, userId).run();
    return json({ ok: true });
  }

  const title = url.searchParams.get("title")?.trim() ?? "";
  const mime = request.headers.get("content-type");
  const size = Number(request.headers.get("content-length"));
  if (!title || title.length > 60) return json({ error: "Enter a title of up to 60 characters." }, 400);
  if (!["video/mp4", "video/webm"].includes(mime)) return json({ error: "Choose an MP4 or WebM clip." }, 415);
  if (!Number.isSafeInteger(size) || size < 12 || size > clipMaxBytes) {
    return json({ error: "Choose a video up to 20 MB." }, 413);
  }
  const profile = await query(`SELECT (SELECT COUNT(*) FROM social_clips WHERE user_id = ?) AS count
    FROM social_profiles WHERE user_id = ?`, userId, userId).first();
  if (!profile) return json({ error: "Save your profile before uploading a clip." }, 409);
  if (profile.count >= clipLimit) return json({ error: "Your profile already has five clips." }, 409);

  const bytes = await readClipBytes(request, size);
  const signature = mime === "video/mp4" ? [0x66, 0x74, 0x79, 0x70] : [0x1a, 0x45, 0xdf, 0xa3];
  const offset = mime === "video/mp4" ? 4 : 0;
  if (!bytes || !signature.every((byte, index) => bytes[offset + index] === byte)) {
    return json({ error: "That file isn’t a supported MP4 or WebM video." }, 415);
  }
  const clipId = crypto.randomUUID().replaceAll("-", "");
  const key = "profile-clips/" + clipId;
  await bucket.put(key, bytes, { httpMetadata: { contentType: mime } });
  try {
    const result = await query(
      `INSERT INTO social_clips (id, user_id, title, mime, size, created_at)
       SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM social_clips WHERE user_id = ?) < ?`,
      clipId, userId, title, mime, size, Date.now(), userId, clipLimit,
    ).run();
    if (result.meta.changes) return json({ clip: { id: clipId, title } }, 201);
  } catch (error) {
    await bucket.delete(key);
    throw error;
  }
  await bucket.delete(key);
  return json({ error: "Your profile already has five clips." }, 409);
}
